/**
 * Tax Rules and Regulations Registry
 * 
 * Sourced authoritatively from:
 * 1. Income Tax Act, 1961 (Government of India / Ministry of Finance)
 * 2. Finance Act, 2023 (Section 50AA - Specified Mutual Funds)
 * 3. Finance (No. 2) Act, 2024 (Enacted August 2024, Effective July 23, 2024)
 *    - Section 111A (Short-term capital gains on equity)
 *    - Section 112 (Long-term capital gains on other capital assets)
 *    - Section 112A (Long-term capital gains on equity)
 *    - Section 50AA amended (Exclusion of Gold/Silver ETFs, applicability to debt funds)
 *    - Section 2(42A) amended (Holding period rationalization)
 */

import Decimal from 'decimal.js';

export type TaxAssetType =
  | 'EQUITY_LISTED'
  | 'EQUITY_ETF'
  | 'EQUITY_MUTUAL_FUND'
  | 'DEBT_MUTUAL_FUND'
  | 'DEBT_OTHER'
  | 'UNLISTED_BOND'
  | 'UNLISTED_DEBENTURE'
  | 'MARKET_LINKED_DEBENTURE'
  | 'GOLD_ETF'
  | 'GOLD_OTHER'
  | 'SILVER_ETF'
  | 'SILVER_OTHER'
  | 'OTHER';

export type TaxAssetClass = 'EQUITY' | 'DEBT' | 'GOLD' | 'SILVER' | 'OTHER';

export type CapitalGainClassification = 'SHORT_TERM' | 'LONG_TERM';

export type TaxResolutionStatus =
  | 'RESOLVED'
  | 'UNRESOLVED_ACQUISITION'
  | 'UNRESOLVED_TAX_CLASSIFICATION';

export type TaxRuleVersionId =
  | 'IN_TAX_PRE_JULY_2024'
  | 'IN_TAX_POST_JULY_2024'
  | 'IN_TAX_FY_2026_27';

export interface TaxRuleMetadata {
  versionId: TaxRuleVersionId;
  versionName: string;
  effectiveFrom: string; // ISO date string
  effectiveTo: string | null; // ISO date string or null if current
  description: string;
  statutorySources: {
    act: string;
    sections: string[];
    officialUrl: string;
    effectiveDate: string;
    summary: string;
  }[];
}

export interface AssetTaxRule {
  assetType: TaxAssetType;
  assetClass: TaxAssetClass;
  holdingPeriodMonthsThreshold: number; // > threshold = LONG_TERM
  stcgRateDescription: string;
  stcgRatePercent: number | null; // null if slab rate
  ltcgRateDescription: string;
  ltcgRatePercent: number | null;
  equityLtcgExemptionLimit: number; // e.g. 100000 or 125000
  indexationAllowed: boolean;
  notes: string;
}

export interface StatutorySourceDetail {
  ruleName: string;
  financialYear: string;
  effectiveDate: string;
  eligibilityCondition: string;
  measurementMethod: string;
  officialSource: string;
  sourceUrl: string;
  applicableInstruments: string[];
  taxTreatment: string;
  statutoryAct: string;
  documentationNotes: string[];
}

export const SECTION_50AA_FY_2026_27_RULE: StatutorySourceDetail = {
  ruleName: 'Section 50AA — Special provision for computation of capital gains in case of Specified Mutual Fund or Market Linked Debenture',
  financialYear: 'FY 2026-27 (Assessment Year 2027-28)',
  effectiveDate: '2026-04-01',
  eligibilityCondition:
    'Applies to (1) Specified Mutual Fund: a mutual fund where more than 65% of its total proceeds is invested in debt and money market instruments, or a qualifying fund of funds investing 65% or more of its total proceeds in units of such specified mutual funds, acquired on or after April 1, 2023; (2) Market Linked Debentures; (3) Unlisted debentures and unlisted bonds transferred on or after July 23, 2024. Excludes Gold/Silver ETFs, equity-oriented funds, and non-debt mutual funds.',
  measurementMethod:
    'Percentage of total proceeds invested in debt and money-market instruments (debtMoneyMarketAllocationPercent > 65.00%) or qualifying specified mutual funds (qualifyingSpecifiedFundAllocationPercent >= 65.00%) based on daily average or statutory portfolio composition.',
  officialSource: 'Income Tax Department, Government of India (Ministry of Finance)',
  sourceUrl: 'https://incometaxindia.gov.in',
  applicableInstruments: [
    'Specified Mutual Funds (more than 65% in debt and money-market instruments, or qualifying fund of funds: 65% or more)',
    'Market Linked Debentures (MLDs)',
    'Unlisted Bonds and Debentures (transferred on or after July 23, 2024)',
  ],
  taxTreatment:
    'Deemed Short-Term Capital Gains (STCG) taxable at applicable investor income slab rates without indexation benefit.',
  statutoryAct:
    'Income Tax Act, 1961 as inserted by Finance Act, 2023 and amended by Finance (No. 2) Act, 2024',
  documentationNotes: [
    'Units of Specified Mutual Funds acquired before April 1, 2023 are grandfathered from Section 50AA deeming provisions.',
    'Finance (No. 2) Act, 2024 rationalized Section 50AA: unlisted debentures and unlisted bonds transferred on or after July 23, 2024 are deemed short-term capital assets.',
    'Disposals of unlisted bonds/debentures prior to July 23, 2024 are NOT governed by Section 50AA and retain historical capital gains treatment.',
    'For FY 2026-27, a Specified Mutual Fund requires more than 65% debt and money-market allocation, or qualifying fund-of-fund: 65% or more.',
  ],
};

export const TAX_RULE_VERSIONS: Record<TaxRuleVersionId, TaxRuleMetadata> = {
  IN_TAX_PRE_JULY_2024: {
    versionId: 'IN_TAX_PRE_JULY_2024',
    versionName: 'Indian Income Tax Regime (Pre-July 23, 2024)',
    effectiveFrom: '2023-04-01',
    effectiveTo: '2024-07-22',
    description: 'Capital gains tax rules applicable prior to Finance (No. 2) Act, 2024 amendments.',
    statutorySources: [
      {
        act: 'Income Tax Act, 1961 as amended by Finance Act, 2023',
        sections: ['Section 111A', 'Section 112', 'Section 112A', 'Section 50AA', 'Section 2(42A)', 'Section 48 Proviso'],
        officialUrl: 'https://incometaxindia.gov.in',
        effectiveDate: '2023-04-01',
        summary:
          'Equity STCG taxed at 15% (Sec 111A). Equity LTCG taxed at 10% exceeding Rs 1,00,000 exemption (Sec 112A). Debt mutual funds acquired on/after 2023-04-01 deemed STCG under Sec 50AA. Gold/Silver holding threshold 36 months.',
      },
    ],
  },
  IN_TAX_POST_JULY_2024: {
    versionId: 'IN_TAX_POST_JULY_2024',
    versionName: 'Indian Income Tax Regime (Finance (No. 2) Act, 2024)',
    effectiveFrom: '2024-07-23',
    effectiveTo: '2026-03-31',
    description:
      'Capital gains tax rationalization introduced by Finance (No. 2) Act, 2024 effective July 23, 2024 through FY 2025-26.',
    statutorySources: [
      {
        act: 'Finance (No. 2) Act, 2024 (Act No. 15 of 2024)',
        sections: [
          'Section 111A (amended to 20%)',
          'Section 112 (amended to 12.5% without indexation)',
          'Section 112A (amended to 12.5% with Rs 1.25L exemption)',
          'Section 50AA (amended to exclude Gold/Silver ETFs)',
          'Section 2(42A) (holding periods rationalized to 12m for listed, 24m for unlisted)',
          'Section 48 Proviso (Securities Transaction Tax non-deductible)',
        ],
        officialUrl: 'https://incometaxindia.gov.in',
        effectiveDate: '2024-07-23',
        summary:
          'Equity STCG increased to 20%. Equity LTCG rationalized to 12.5% with exemption limit increased to Rs 1,25,000. Gold/Silver ETFs holding threshold reduced to 12 months with LTCG at 12.5% without indexation. Debt mutual funds remain deemed STCG under Sec 50AA.',
      },
    ],
  },
  IN_TAX_FY_2026_27: {
    versionId: 'IN_TAX_FY_2026_27',
    versionName: 'Indian Income Tax Regime (FY 2026-27 / AY 2027-28)',
    effectiveFrom: '2026-04-01',
    effectiveTo: '2027-03-31',
    description:
      'Statutory capital gains rules applicable for Financial Year 2026-27 (Assessment Year 2027-28).',
    statutorySources: [
      {
        act: 'Income Tax Act, 1961 as amended by Finance (No. 2) Act, 2024',
        sections: [
          'Section 111A (20% on listed equity/ETFs/funds with STT paid)',
          'Section 112 (12.5% on other capital assets without indexation)',
          'Section 112A (12.5% on listed equity/ETFs/funds exceeding ₹1.25L exemption limit)',
          'Section 50AA (specified debt mutual funds deemed STCG at applicable slab rates)',
          'Section 48 Proviso (transfer expenses deductible; STT strictly non-deductible)',
          'Section 2(42A) (12 months for listed equity/ETFs; 24 months for unlisted/other assets)',
          'Section 56(2)(i) (dividends taxed as Income from Other Sources at applicable slab rates)',
        ],
        officialUrl: 'https://incometaxindia.gov.in',
        effectiveDate: '2026-04-01',
        summary:
          'Financial Year 2026-27 statutory rules: Section 111A STCG 20%, Section 112A LTCG 12.5% exceeding ₹1,25,000 exemption where STT is paid. Specified debt mutual funds governed by Section 50AA as deemed short-term capital gains at slab rates. Listed Gold/Silver ETFs: 12 months holding threshold, 12.5% LTCG without indexation under Sec 112, STCG at slab rates. Transfer fees and brokerage deductible under Section 48; STT strictly non-deductible per Section 48 proviso.',
      },
    ],
  },
};

/**
 * Maps a specific tax asset type to its broad asset class.
 */
export function getAssetClassForTaxType(taxType: TaxAssetType): TaxAssetClass {
  switch (taxType) {
    case 'EQUITY_LISTED':
    case 'EQUITY_ETF':
    case 'EQUITY_MUTUAL_FUND':
      return 'EQUITY';
    case 'DEBT_MUTUAL_FUND':
    case 'DEBT_OTHER':
    case 'UNLISTED_BOND':
    case 'UNLISTED_DEBENTURE':
    case 'MARKET_LINKED_DEBENTURE':
      return 'DEBT';
    case 'GOLD_ETF':
    case 'GOLD_OTHER':
      return 'GOLD';
    case 'SILVER_ETF':
    case 'SILVER_OTHER':
      return 'SILVER';
    default:
      return 'OTHER';
  }
}

/**
 * Resolves the applicable tax rule version based on transaction disposal date.
 * Under Indian Finance (No. 2) Act 2024, transfers on or after July 23, 2024
 * fall under the post-July 2024 regime. FY 2026-27 starts 2026-04-01.
 */
export function resolveTaxRuleVersion(disposalDate: Date | string): TaxRuleVersionId {
  const d = new Date(disposalDate);
  const cutoffFY2627 = new Date('2026-04-01T00:00:00.000Z');
  const cutoffPostJuly24 = new Date('2024-07-23T00:00:00.000Z');

  if (d >= cutoffFY2627) {
    return 'IN_TAX_FY_2026_27';
  }
  if (d >= cutoffPostJuly24) {
    return 'IN_TAX_POST_JULY_2024';
  }
  return 'IN_TAX_PRE_JULY_2024';
}

/**
 * Gets rules for a specific version and asset type.
 */
export function getTaxRule(versionId: TaxRuleVersionId, assetType: TaxAssetType): AssetTaxRule {
  const assetClass = getAssetClassForTaxType(assetType);

  if (versionId === 'IN_TAX_FY_2026_27') {
    switch (assetType) {
      case 'EQUITY_LISTED':
      case 'EQUITY_ETF':
      case 'EQUITY_MUTUAL_FUND':
        return {
          assetType,
          assetClass: 'EQUITY',
          holdingPeriodMonthsThreshold: 12, // > 12 months = LTCG
          stcgRateDescription: '20% (Sec 111A)',
          stcgRatePercent: 20,
          ltcgRateDescription: '12.5% exceeding ₹1,25,000 exemption (Sec 112A)',
          ltcgRatePercent: 12.5,
          equityLtcgExemptionLimit: 125000,
          indexationAllowed: false,
          notes: 'FY 2026-27 (AY 2027-28): Section 111A STCG 20%, Section 112A LTCG 12.5% on gains over ₹1.25L with STT paid.',
        };
      case 'DEBT_MUTUAL_FUND':
        return {
          assetType,
          assetClass: 'DEBT',
          holdingPeriodMonthsThreshold: 24, // Standard debt MF threshold under Section 2(42A); deemed STCG only when Section 50AA eligible
          stcgRateDescription: 'Slab Rate',
          stcgRatePercent: null,
          ltcgRateDescription: '12.5% without indexation (Sec 112)',
          ltcgRatePercent: 12.5,
          equityLtcgExemptionLimit: 0,
          indexationAllowed: false,
          notes: 'FY 2026-27 Section 50AA: Capital gains from specified debt mutual funds deemed STCG at slab rates when explicit Section 50AA eligibility is confirmed. Otherwise standard 24-month rule applies.',
        };
      case 'MARKET_LINKED_DEBENTURE':
        return {
          assetType,
          assetClass: 'DEBT',
          holdingPeriodMonthsThreshold: 0, // Section 50AA deemed STCG
          stcgRateDescription: 'Slab Rate (Section 50AA deemed STCG)',
          stcgRatePercent: null,
          ltcgRateDescription: 'N/A (Section 50AA deemed STCG)',
          ltcgRatePercent: null,
          equityLtcgExemptionLimit: 0,
          indexationAllowed: false,
          notes: 'Section 50AA (Finance Act, 2023): Market Linked Debentures (MLDs) are deemed short-term capital assets taxed at investor slab rates.',
        };
      case 'UNLISTED_BOND':
      case 'UNLISTED_DEBENTURE':
        return {
          assetType,
          assetClass: 'DEBT',
          holdingPeriodMonthsThreshold: 0, // Section 50AA(i) deemed STCG
          stcgRateDescription: 'Slab Rate (Section 50AA deemed STCG)',
          stcgRatePercent: null,
          ltcgRateDescription: 'N/A (Section 50AA deemed STCG)',
          ltcgRatePercent: null,
          equityLtcgExemptionLimit: 0,
          indexationAllowed: false,
          notes: 'Section 50AA(i) (Finance (No. 2) Act, 2024, effective 2024-07-23): Unlisted debentures and bonds transferred on or after July 23, 2024 are deemed short-term capital assets taxed at investor slab rates, overriding ordinary 24-month LTCG.',
        };
      case 'DEBT_OTHER':
        return {
          assetType,
          assetClass: 'DEBT',
          holdingPeriodMonthsThreshold: 24, // 24 months under Section 2(42A)
          stcgRateDescription: 'Slab Rate',
          stcgRatePercent: null,
          ltcgRateDescription: '12.5% without indexation (Sec 112)',
          ltcgRatePercent: 12.5,
          equityLtcgExemptionLimit: 0,
          indexationAllowed: false,
          notes: 'FY 2026-27: Other debt instruments held > 24 months taxed at 12.5% without indexation under Section 112.',
        };
      case 'GOLD_ETF':
      case 'SILVER_ETF':
        return {
          assetType,
          assetClass: assetType === 'GOLD_ETF' ? 'GOLD' : 'SILVER',
          holdingPeriodMonthsThreshold: 12, // Listed ETF threshold is 12 months
          stcgRateDescription: 'Slab Rate',
          stcgRatePercent: null,
          ltcgRateDescription: '12.5% without indexation (Sec 112)',
          ltcgRatePercent: 12.5,
          equityLtcgExemptionLimit: 0,
          indexationAllowed: false,
          notes: 'FY 2026-27: Listed Gold & Silver ETFs held > 12 months taxed at 12.5% without indexation under Section 112. No ₹1.25L equity exemption.',
        };
      case 'GOLD_OTHER':
      case 'SILVER_OTHER':
        return {
          assetType,
          assetClass: assetType === 'GOLD_OTHER' ? 'GOLD' : 'SILVER',
          holdingPeriodMonthsThreshold: 24, // Unlisted precious metals threshold 24 months
          stcgRateDescription: 'Slab Rate',
          stcgRatePercent: null,
          ltcgRateDescription: '12.5% without indexation (Sec 112)',
          ltcgRatePercent: 12.5,
          equityLtcgExemptionLimit: 0,
          indexationAllowed: false,
          notes: 'FY 2026-27: Unlisted precious metals held > 24 months taxed at 12.5% without indexation under Section 112.',
        };
      default:
        return {
          assetType,
          assetClass: 'OTHER',
          holdingPeriodMonthsThreshold: 24,
          stcgRateDescription: 'Slab Rate',
          stcgRatePercent: null,
          ltcgRateDescription: '12.5% without indexation (Sec 112)',
          ltcgRatePercent: 12.5,
          equityLtcgExemptionLimit: 0,
          indexationAllowed: false,
          notes: 'FY 2026-27: General capital assets held > 24 months taxed at 12.5% without indexation under Section 112.',
        };
    }
  }

  if (versionId === 'IN_TAX_POST_JULY_2024') {
    switch (assetType) {
      case 'EQUITY_LISTED':
      case 'EQUITY_ETF':
      case 'EQUITY_MUTUAL_FUND':
        return {
          assetType,
          assetClass: 'EQUITY',
          holdingPeriodMonthsThreshold: 12, // > 12 months = LTCG
          stcgRateDescription: '20% (Sec 111A)',
          stcgRatePercent: 20,
          ltcgRateDescription: '12.5% exceeding ₹1,25,000 exemption (Sec 112A)',
          ltcgRatePercent: 12.5,
          equityLtcgExemptionLimit: 125000,
          indexationAllowed: false,
          notes: 'Finance (No. 2) Act 2024: STCG 20%, LTCG 12.5% on gains over ₹1.25L.',
        };
      case 'DEBT_MUTUAL_FUND':
        return {
          assetType,
          assetClass: 'DEBT',
          holdingPeriodMonthsThreshold: 24, // Standard debt MF threshold under Section 2(42A); deemed STCG only when Section 50AA eligible
          stcgRateDescription: 'Slab Rate',
          stcgRatePercent: null,
          ltcgRateDescription: '12.5% without indexation (Sec 112)',
          ltcgRatePercent: 12.5,
          equityLtcgExemptionLimit: 0,
          indexationAllowed: false,
          notes: 'Section 50AA: Capital gains from specified debt mutual funds deemed STCG at slab rates when explicit Section 50AA eligibility is confirmed. Otherwise standard 24-month rule applies.',
        };
      case 'MARKET_LINKED_DEBENTURE':
        return {
          assetType,
          assetClass: 'DEBT',
          holdingPeriodMonthsThreshold: 0, // Section 50AA deemed STCG
          stcgRateDescription: 'Slab Rate (Section 50AA deemed STCG)',
          stcgRatePercent: null,
          ltcgRateDescription: 'N/A (Section 50AA deemed STCG)',
          ltcgRatePercent: null,
          equityLtcgExemptionLimit: 0,
          indexationAllowed: false,
          notes: 'Section 50AA (Finance Act, 2023): Market Linked Debentures (MLDs) are deemed short-term capital assets taxed at investor slab rates.',
        };
      case 'UNLISTED_BOND':
      case 'UNLISTED_DEBENTURE':
        return {
          assetType,
          assetClass: 'DEBT',
          holdingPeriodMonthsThreshold: 0, // Section 50AA(i) deemed STCG
          stcgRateDescription: 'Slab Rate (Section 50AA deemed STCG)',
          stcgRatePercent: null,
          ltcgRateDescription: 'N/A (Section 50AA deemed STCG)',
          ltcgRatePercent: null,
          equityLtcgExemptionLimit: 0,
          indexationAllowed: false,
          notes: 'Section 50AA(i) (Finance (No. 2) Act, 2024, effective 2024-07-23): Unlisted debentures and bonds transferred on or after July 23, 2024 are deemed short-term capital assets taxed at investor slab rates.',
        };
      case 'DEBT_OTHER':
        return {
          assetType,
          assetClass: 'DEBT',
          holdingPeriodMonthsThreshold: 24, // 24 months under amended Sec 2(42A)
          stcgRateDescription: 'Slab Rate',
          stcgRatePercent: null,
          ltcgRateDescription: '12.5% without indexation (Sec 112)',
          ltcgRatePercent: 12.5,
          equityLtcgExemptionLimit: 0,
          indexationAllowed: false,
          notes: 'Other debt instruments held > 24 months taxed at 12.5% without indexation.',
        };
      case 'GOLD_ETF':
      case 'SILVER_ETF':
        return {
          assetType,
          assetClass: assetType === 'GOLD_ETF' ? 'GOLD' : 'SILVER',
          holdingPeriodMonthsThreshold: 12, // Listed ETF threshold is 12 months under amended Sec 2(42A)
          stcgRateDescription: 'Slab Rate',
          stcgRatePercent: null,
          ltcgRateDescription: '12.5% without indexation (Sec 112)',
          ltcgRatePercent: 12.5,
          equityLtcgExemptionLimit: 0,
          indexationAllowed: false,
          notes: 'Listed Gold & Silver ETFs held > 12 months taxed at 12.5% without indexation. No ₹1.25L equity exemption.',
        };
      case 'GOLD_OTHER':
      case 'SILVER_OTHER':
        return {
          assetType,
          assetClass: assetType === 'GOLD_OTHER' ? 'GOLD' : 'SILVER',
          holdingPeriodMonthsThreshold: 24, // Physical/unlisted precious metals threshold 24 months
          stcgRateDescription: 'Slab Rate',
          stcgRatePercent: null,
          ltcgRateDescription: '12.5% without indexation (Sec 112)',
          ltcgRatePercent: 12.5,
          equityLtcgExemptionLimit: 0,
          indexationAllowed: false,
          notes: 'Other gold/silver held > 24 months taxed at 12.5% without indexation.',
        };
      default:
        return {
          assetType,
          assetClass: 'OTHER',
          holdingPeriodMonthsThreshold: 24,
          stcgRateDescription: 'Slab Rate',
          stcgRatePercent: null,
          ltcgRateDescription: '12.5% without indexation',
          ltcgRatePercent: 12.5,
          equityLtcgExemptionLimit: 0,
          indexationAllowed: false,
          notes: 'General asset class rules.',
        };
    }
  }

  // Pre-July 2024 Regime
  switch (assetType) {
    case 'EQUITY_LISTED':
    case 'EQUITY_ETF':
    case 'EQUITY_MUTUAL_FUND':
      return {
        assetType,
        assetClass: 'EQUITY',
        holdingPeriodMonthsThreshold: 12,
        stcgRateDescription: '15% (Sec 111A)',
        stcgRatePercent: 15,
        ltcgRateDescription: '10% exceeding ₹1,00,000 exemption (Sec 112A)',
        ltcgRatePercent: 10,
        equityLtcgExemptionLimit: 100000,
        indexationAllowed: false,
        notes: 'Pre-July 23, 2024: STCG 15%, LTCG 10% on gains over ₹1.00L.',
      };
    case 'DEBT_MUTUAL_FUND':
      return {
        assetType,
        assetClass: 'DEBT',
        holdingPeriodMonthsThreshold: 36, // Standard pre-July 23, 2024 threshold for unlisted/debt MF
        stcgRateDescription: 'Slab Rate',
        stcgRatePercent: null,
        ltcgRateDescription: '20% with indexation',
        ltcgRatePercent: 20,
        equityLtcgExemptionLimit: 0,
        indexationAllowed: true,
        notes: 'Pre-July 23, 2024 Debt Mutual Fund: Units acquired before 2023-04-01 get indexation benefit (>36 months). Section 50AA deemed STCG applies only when confirmed eligible.',
      };
    case 'MARKET_LINKED_DEBENTURE':
      return {
        assetType,
        assetClass: 'DEBT',
        holdingPeriodMonthsThreshold: 0, // Section 50AA deemed STCG (effective 2023-04-01)
        stcgRateDescription: 'Slab Rate (Section 50AA deemed STCG)',
        stcgRatePercent: null,
        ltcgRateDescription: 'N/A (Section 50AA deemed STCG)',
        ltcgRatePercent: null,
        equityLtcgExemptionLimit: 0,
        indexationAllowed: false,
        notes: 'Section 50AA (Finance Act, 2023, effective 2023-04-01): Market Linked Debentures (MLDs) are deemed short-term capital assets taxed at investor slab rates.',
      };
    case 'UNLISTED_BOND':
    case 'UNLISTED_DEBENTURE':
      return {
        assetType,
        assetClass: 'DEBT',
        holdingPeriodMonthsThreshold: 36, // Standard pre-July 23, 2024 unlisted debt threshold
        stcgRateDescription: 'Slab Rate',
        stcgRatePercent: null,
        ltcgRateDescription: '20% with indexation (Sec 112)',
        ltcgRatePercent: 20,
        equityLtcgExemptionLimit: 0,
        indexationAllowed: true,
        notes: 'Pre-July 23, 2024: Section 50AA did not apply to plain unlisted bonds and debentures. Held > 36 months eligible for 20% LTCG with indexation under Section 112.',
      };
    case 'DEBT_OTHER':
      return {
        assetType,
        assetClass: 'DEBT',
        holdingPeriodMonthsThreshold: 36,
        stcgRateDescription: 'Slab Rate',
        stcgRatePercent: null,
        ltcgRateDescription: '20% with indexation (Sec 112)',
        ltcgRatePercent: 20,
        equityLtcgExemptionLimit: 0,
        indexationAllowed: true,
        notes: 'Debt instruments held > 36 months qualify for LTCG with indexation.',
      };
    case 'GOLD_ETF':
    case 'SILVER_ETF':
    case 'GOLD_OTHER':
    case 'SILVER_OTHER':
      return {
        assetType,
        assetClass: assetType.includes('GOLD') ? 'GOLD' : 'SILVER',
        holdingPeriodMonthsThreshold: 36,
        stcgRateDescription: 'Slab Rate',
        stcgRatePercent: null,
        ltcgRateDescription: '20% with indexation',
        ltcgRatePercent: 20,
        equityLtcgExemptionLimit: 0,
        indexationAllowed: true,
        notes: 'Pre-July 2024: 36-month holding period for long-term classification.',
      };
    default:
      return {
        assetType,
        assetClass: 'OTHER',
        holdingPeriodMonthsThreshold: 36,
        stcgRateDescription: 'Slab Rate',
        stcgRatePercent: null,
        ltcgRateDescription: '20% with indexation',
        ltcgRatePercent: 20,
        equityLtcgExemptionLimit: 0,
        indexationAllowed: true,
        notes: 'General asset class rules.',
      };
  }
}

/**
 * Financial Year Resolver for India (April 1 to March 31).
 * E.g., Date 2025-06-15 -> 'FY 2025-26'
 *       Date 2025-01-10 -> 'FY 2024-25'
 *       Date 2025-03-31 -> 'FY 2024-25'
 *       Date 2025-04-01 -> 'FY 2025-26'
 */
export function getFinancialYearForDate(date: Date | string): string {
  const d = new Date(date);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth(); // 0 = Jan, 2 = Mar, 3 = Apr

  if (month >= 3) {
    // April (3) to December (11)
    const nextYearSuffix = String((year + 1) % 100).padStart(2, '0');
    return `FY ${year}-${nextYearSuffix}`;
  } else {
    // January (0) to March (2)
    const yearSuffix = String(year % 100).padStart(2, '0');
    return `FY ${year - 1}-${yearSuffix}`;
  }
}

/**
 * Returns UTC start and end timestamps for a given Indian Financial Year string.
 * E.g. 'FY 2025-26' -> startDate: 2025-04-01T00:00:00.000Z, endDate: 2026-03-31T23:59:59.999Z
 */
export function getFinancialYearDateRange(fy: string): { startDate: Date; endDate: Date } {
  const match = fy.match(/FY\s*(\d{4})[-/](\d{2,4})/i);
  if (!match) {
    throw new Error(`Invalid Financial Year format '${fy}'. Expected format 'FY YYYY-YY' (e.g. 'FY 2025-26').`);
  }
  const startYear = parseInt(match[1], 10);
  const startDate = new Date(Date.UTC(startYear, 3, 1, 0, 0, 0, 0));
  const endDate = new Date(Date.UTC(startYear + 1, 2, 31, 23, 59, 59, 999));
  return { startDate, endDate };
}

/**
 * Generates an array of available/suggested Indian Financial Years.
 */
export function generateFinancialYearList(startYear = 2021, endYear?: number): string[] {
  const currentFyStr = getFinancialYearForDate(new Date());
  const currentStartYear = parseInt(currentFyStr.replace(/[^0-9]/g, '').slice(0, 4), 10);
  const targetEndYear = endYear || currentStartYear + 1;

  const fys: string[] = [];
  for (let y = targetEndYear; y >= startYear; y--) {
    const nextYearSuffix = String((y + 1) % 100).padStart(2, '0');
    fys.push(`FY ${y}-${nextYearSuffix}`);
  }
  return fys;
}

/**
 * Calculates holding period between acquisition date and disposal date.
 * Returns days and exact months difference.
 */
export function calculateHoldingPeriod(
  acquisitionDate: Date | string,
  disposalDate: Date | string
): { days: number; months: number } {
  const acq = new Date(acquisitionDate);
  const disp = new Date(disposalDate);

  if (disp.getTime() < acq.getTime()) {
    return { days: 0, months: 0 };
  }

  const diffMs = disp.getTime() - acq.getTime();
  const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  // Precise month count with calendar boundaries
  let months = (disp.getUTCFullYear() - acq.getUTCFullYear()) * 12 + (disp.getUTCMonth() - acq.getUTCMonth());
  if (disp.getUTCDate() < acq.getUTCDate()) {
    months -= 1;
  }

  return { days, months: Math.max(0, months) };
}

export type TransactionChargeType =
  | 'BROKERAGE'
  | 'EXCHANGE_CHARGES'
  | 'SEBI_CHARGES'
  | 'STAMP_DUTY'
  | 'GST'
  | 'STT'
  | 'OTHER';

export interface ChargeItem {
  type: TransactionChargeType;
  amount: Decimal | number | string;
}

/**
 * Evaluates charges for deductible allowable expenses vs non-deductible STT.
 * Section 48(i): Brokerage, exchange turnover charges, SEBI charges, stamp duty, GST are allowable.
 * Section 48 Proviso: STT is explicitly non-deductible.
 */
export function classifyTransactionCharges(
  charges: ChargeItem[]
): {
  allowableExpenses: Decimal;
  nonDeductibleStt: Decimal;
  totalCharges: Decimal;
} {
  let allowable = new Decimal(0);
  let stt = new Decimal(0);

  for (const c of charges) {
    const amt = new Decimal(c.amount || 0);
    if (c.type === 'STT') {
      stt = stt.plus(amt);
    } else {
      allowable = allowable.plus(amt);
    }
  }

  return {
    allowableExpenses: allowable,
    nonDeductibleStt: stt,
    totalCharges: allowable.plus(stt),
  };
}

export interface TaxEligibilityContext {
  isEquityEligible112a?: boolean | null;
  sttPaid?: boolean | null;
  section50AAEligible?: boolean | null;
  debtMoneyMarketAllocationPercent?: number | string | null;
  qualifyingSpecifiedFundAllocationPercent?: number | string | null;
  allocationMeasurementMethod?: string | null;
  equityAllocationPercent?: number | string | null;
  isUnlisted?: boolean | null;
  isListed?: boolean | null;
  taxAssetType?: string | null;
  instrumentType?: string | null;
  assetClass?: string | null;
  taxRuleVersion?: TaxRuleVersionId | null;
  metadata?: any;
}

/**
 * Determines whether an instrument is eligible for Section 112A / Section 111A concessional rates.
 * Under Indian Tax Law (Finance (No. 2) Act, 2024 & Section 112A/111A):
 * - Listed Equity Shares: eligible if STT paid on acquisition and transfer (CBDT notified exceptions).
 * - Equity-oriented Mutual Funds: eligible if STT paid on redemption (equity holding >= 65%).
 * - If explicit flag is provided, it is strictly honored.
 * - Do NOT guess eligibility from instrument name alone.
 */
export function isSection112AEligible(context: TaxEligibilityContext): boolean {
  if (context.isEquityEligible112a !== undefined && context.isEquityEligible112a !== null) {
    return Boolean(context.isEquityEligible112a);
  }

  if (context.sttPaid === false) {
    return false;
  }

  if (context.metadata) {
    try {
      const parsed = typeof context.metadata === 'string' ? JSON.parse(context.metadata) : context.metadata;
      if (parsed.isEquityEligible112a !== undefined && parsed.isEquityEligible112a !== null) {
        return Boolean(parsed.isEquityEligible112a);
      }
      if (parsed.sttPaid === false) {
        return false;
      }
      if (parsed.equityAllocationPercent !== undefined && Number(parsed.equityAllocationPercent) < 65) {
        return false;
      }
    } catch {
      // ignore parse errors
    }
  }

  const taxType = (context.taxAssetType || '').toUpperCase().trim();
  const itype = (context.instrumentType || '').toUpperCase().trim();

  // Equity Mutual Fund:
  // Must NOT automatically classify every equity mutual fund as eligible.
  // STT must be confirmed (sttPaid === true or confirmed via metadata), and equity allocation >= 65%.
  if (taxType === 'EQUITY_MUTUAL_FUND' || itype === 'MUTUAL_FUND') {
    const hasSttPaid =
      context.sttPaid === true ||
      (context.metadata &&
        (context.metadata.sttPaid === true ||
          (typeof context.metadata === 'string' && context.metadata.includes('"sttPaid":true'))));
    if (!hasSttPaid) {
      return false;
    }
    let equityAlloc: number | null = null;
    if (context.equityAllocationPercent !== undefined && context.equityAllocationPercent !== null) {
      equityAlloc = Number(context.equityAllocationPercent);
    } else if (context.metadata) {
      try {
        const parsed = typeof context.metadata === 'string' ? JSON.parse(context.metadata) : context.metadata;
        if (parsed.equityAllocationPercent !== undefined) {
          equityAlloc = Number(parsed.equityAllocationPercent);
        }
      } catch {}
    }
    if (equityAlloc !== null && equityAlloc < 65) {
      return false;
    }
    return true;
  }

  // Listed Equity Stock or Equity ETF:
  if (taxType === 'EQUITY_LISTED' || taxType === 'EQUITY_ETF' || itype === 'STOCK') {
    return true;
  }

  return false;
}

/**
 * Evaluates Section 50AA eligibility using a strict three-state model:
 * - KNOWN_ELIGIBLE (eligible: true)   -> Apply Section 50AA deemed STCG
 * - KNOWN_NOT_ELIGIBLE (eligible: false) -> Apply applicable non-50AA capital gains rules
 * - UNKNOWN (eligible: null)            -> UNRESOLVED_TAX_CLASSIFICATION
 *
 * Statutory Order of Precedence:
 * 1. Identify instrument / tax type
 * 2. Identify applicable financial-year / rule version
 * 3. Apply statutory date gates (MUST override explicit eligibility metadata)
 * 4. Apply instrument-specific Section 50AA scope & statutory allocation metrics
 * 5. Evaluate explicit eligibility metadata (as classification evidence, never overriding statutory dates)
 * 6. Return Section 50AA, normal tax rule, or unresolved classification
 */
export function isSection50AAEligible(
  context?: TaxEligibilityContext,
  acquisitionDate?: Date | string,
  disposalDate?: Date | string
): { eligible: boolean | null; unresolvedReason: string | null } {
  if (!context) {
    return { eligible: null, unresolvedReason: 'MISSING_SECTION_50AA_ELIGIBILITY' };
  }

  // 1. Identify instrument / tax type
  const taxType = (context.taxAssetType || '').toUpperCase().trim();
  const itype = (context.instrumentType || '').toUpperCase().trim();
  const aClass = (context.assetClass || '').toUpperCase().trim();

  // 2. Identify applicable financial-year / rule version
  const versionId: TaxRuleVersionId =
    context.taxRuleVersion ||
    (disposalDate ? resolveTaxRuleVersion(disposalDate) : 'IN_TAX_FY_2026_27');

  // Extract explicit metadata flag (treated as classification evidence, NOT a bypass of statutory date gates)
  let explicitFlag: boolean | null = null;
  if (context.section50AAEligible !== undefined && context.section50AAEligible !== null) {
    explicitFlag = Boolean(context.section50AAEligible);
  } else if (context.metadata) {
    try {
      const parsed = typeof context.metadata === 'string' ? JSON.parse(context.metadata) : context.metadata;
      if (parsed.section50AAEligible !== undefined && parsed.section50AAEligible !== null) {
        explicitFlag = Boolean(parsed.section50AAEligible);
      } else if (parsed.isSpecifiedMutualFund !== undefined && parsed.isSpecifiedMutualFund !== null) {
        explicitFlag = Boolean(parsed.isSpecifiedMutualFund);
      }
    } catch {}
  }

  // -------------------------------------------------------------
  // 3. MARKET LINKED DEBENTURES (MLD)
  // -------------------------------------------------------------
  // Scope: Distinct statutory classification under Section 50AA (Finance Act, 2023).
  // MLD ≠ UNLISTED_BOND ≠ UNLISTED_DEBENTURE.
  // Independent of unlisted-bond July 23, 2024 cutoff.
  if (
    taxType === 'MARKET_LINKED_DEBENTURE' ||
    itype === 'MLD' ||
    itype === 'MARKET_LINKED_DEBENTURE'
  ) {
    // Statutory Date Gate: Section 50AA took effect April 1, 2023 under Finance Act, 2023.
    const cutoffMld = new Date('2023-04-01T00:00:00.000Z');
    if (disposalDate) {
      const disp = new Date(disposalDate);
      if (disp < cutoffMld) {
        // Disposals prior to April 1, 2023 are NOT governed by Section 50AA,
        // even if explicit metadata says section50AAEligible = true.
        return { eligible: false, unresolvedReason: null };
      }
      // On or after April 1, 2023: Section 50AA applies by statutory mandate.
      // Explicit metadata (even false) cannot disable the statute.
      return { eligible: true, unresolvedReason: null };
    }
    // If disposalDate is not provided:
    return { eligible: true, unresolvedReason: null };
  }

  // -------------------------------------------------------------
  // 4. UNLISTED BONDS & UNLISTED DEBENTURES
  // -------------------------------------------------------------
  // Statutory Cutoff: Finance (No. 2) Act, 2024 brought unlisted debentures/bonds under Section 50AA
  // strictly with effect from July 23, 2024 (2024-07-23).
  const isDirectUnlistedDebt =
    taxType === 'UNLISTED_BOND' ||
    taxType === 'UNLISTED_DEBENTURE' ||
    itype === 'UNLISTED_BOND' ||
    itype === 'UNLISTED_DEBENTURE';

  const isGenericDebtInstrument =
    taxType === 'BOND' ||
    taxType === 'DEBENTURE' ||
    itype === 'BOND' ||
    itype === 'DEBENTURE';

  if (isDirectUnlistedDebt || isGenericDebtInstrument) {
    let isListed: boolean | null = null;
    if (isDirectUnlistedDebt) {
      isListed = false;
    } else {
      if (context.isListed !== undefined && context.isListed !== null) {
        isListed = Boolean(context.isListed);
      } else if (context.isUnlisted !== undefined && context.isUnlisted !== null) {
        isListed = !context.isUnlisted;
      } else if (context.metadata) {
        try {
          const parsed = typeof context.metadata === 'string' ? JSON.parse(context.metadata) : context.metadata;
          if (parsed.isListed !== undefined && parsed.isListed !== null) {
            isListed = Boolean(parsed.isListed);
          } else if (parsed.isUnlisted !== undefined && parsed.isUnlisted !== null) {
            isListed = !parsed.isUnlisted;
          }
        } catch {}
      }
    }

    if (isListed === true) {
      // Listed plain bond/debenture is NOT covered under Section 50AA
      return { eligible: false, unresolvedReason: null };
    }

    if (isListed === null) {
      // Listing status is unknown
      return { eligible: null, unresolvedReason: 'MISSING_LISTING_STATUS_FOR_SECTION_50AA' };
    }

    // Now confirmed unlisted (isListed === false):
    // Statutory Date Gate: 2024-07-23
    const cutoff50AAUnlisted = new Date('2024-07-23T00:00:00.000Z');
    if (disposalDate) {
      const disp = new Date(disposalDate);
      if (disp < cutoff50AAUnlisted) {
        // Disposals prior to July 23, 2024 are NOT governed by Section 50AA.
        // MUST NOT be overridden by explicit section50AAEligible = true!
        return { eligible: false, unresolvedReason: null };
      }
      // Disposals on or after July 23, 2024 (2024-07-23, 2024-07-24, etc.):
      // By statutory mandate, Section 50AA applies!
      // MUST NOT be disabled by explicit section50AAEligible = false!
      return { eligible: true, unresolvedReason: null };
    }

    // If disposalDate is not provided:
    if (versionId === 'IN_TAX_PRE_JULY_2024') {
      return { eligible: false, unresolvedReason: null };
    }
    return { eligible: true, unresolvedReason: null };
  }

  // -------------------------------------------------------------
  // 5. SPECIFIED MUTUAL FUNDS (DEBT_MUTUAL_FUND)
  // -------------------------------------------------------------
  if (taxType === 'DEBT_MUTUAL_FUND' || (itype === 'MUTUAL_FUND' && aClass === 'DEBT')) {
    // Statutory Date Gate (Acquisition Date):
    // Units acquired BEFORE April 1, 2023 (2023-04-01) are grandfathered by statute
    // from Section 50AA deeming.
    // MUST NOT receive Section 50AA treatment merely because section50AAEligible = true!
    if (acquisitionDate) {
      const acq = new Date(acquisitionDate);
      const effectiveDate50AA = new Date('2023-04-01T00:00:00.000Z');
      if (acq < effectiveDate50AA) {
        return { eligible: false, unresolvedReason: null };
      }
    }

    // Extract allocation fields from context or metadata
    let debtAlloc: number | null = null;
    let fofAlloc: number | null = null;
    let isFofFlag: boolean | null = null;
    let histEquityAlloc: number | null = null;

    if (context.debtMoneyMarketAllocationPercent !== undefined && context.debtMoneyMarketAllocationPercent !== null) {
      debtAlloc = Number(context.debtMoneyMarketAllocationPercent);
    }
    if (context.qualifyingSpecifiedFundAllocationPercent !== undefined && context.qualifyingSpecifiedFundAllocationPercent !== null) {
      fofAlloc = Number(context.qualifyingSpecifiedFundAllocationPercent);
    }
    if (context.equityAllocationPercent !== undefined && context.equityAllocationPercent !== null) {
      histEquityAlloc = Number(context.equityAllocationPercent);
    }

    if (context.metadata) {
      try {
        const parsed = typeof context.metadata === 'string' ? JSON.parse(context.metadata) : context.metadata;
        if (debtAlloc === null && parsed.debtMoneyMarketAllocationPercent !== undefined && parsed.debtMoneyMarketAllocationPercent !== null) {
          debtAlloc = Number(parsed.debtMoneyMarketAllocationPercent);
        }
        if (debtAlloc === null && parsed.debtAllocationPercent !== undefined && parsed.debtAllocationPercent !== null) {
          debtAlloc = Number(parsed.debtAllocationPercent);
        }
        if (fofAlloc === null && parsed.qualifyingSpecifiedFundAllocationPercent !== undefined && parsed.qualifyingSpecifiedFundAllocationPercent !== null) {
          fofAlloc = Number(parsed.qualifyingSpecifiedFundAllocationPercent);
        }
        if (parsed.isQualifyingFundOfFunds !== undefined && parsed.isQualifyingFundOfFunds !== null) {
          isFofFlag = Boolean(parsed.isQualifyingFundOfFunds);
        } else if (parsed.qualifyingFundOfFunds !== undefined && parsed.qualifyingFundOfFunds !== null) {
          isFofFlag = Boolean(parsed.qualifyingFundOfFunds);
        }
        if (histEquityAlloc === null && parsed.equityAllocationPercent !== undefined && parsed.equityAllocationPercent !== null) {
          histEquityAlloc = Number(parsed.equityAllocationPercent);
        }
      } catch {}
    }

    // FY 2026-27 statutory definition:
    // Specified Mutual Fund:
    // - Direct debt/money-market: MORE THAN 65% of total proceeds invested in debt and money-market instruments (debtMoneyMarketAllocationPercent > 65.00%)
    // - Qualifying fund-of-funds: 65% OR MORE invested in specified mutual funds (qualifyingSpecifiedFundAllocationPercent >= 65.00% or isFofFlag === true)
    if (versionId === 'IN_TAX_FY_2026_27') {
      // 1. Debt/money-market percentage check (> 65.00% strictly)
      if (debtAlloc !== null) {
        if (debtAlloc > 65.00) {
          return { eligible: true, unresolvedReason: null };
        }
        // debtAlloc is <= 65.00 (e.g. exactly 65.00% or 60.00%). Check qualifying fund-of-funds (>= 65.00%):
        if (fofAlloc !== null) {
          return { eligible: fofAlloc >= 65.00, unresolvedReason: null };
        }
        if (isFofFlag !== null) {
          return { eligible: isFofFlag, unresolvedReason: null };
        }
        return { eligible: false, unresolvedReason: null };
      }

      // 2. Fund-of-funds percentage check (>= 65.00% strictly)
      if (fofAlloc !== null) {
        return { eligible: fofAlloc >= 65.00, unresolvedReason: null };
      }
      if (isFofFlag !== null) {
        return { eligible: isFofFlag, unresolvedReason: null };
      }

      // 3. Fall back to explicit eligibility metadata if provided:
      if (explicitFlag !== null) {
        return { eligible: explicitFlag, unresolvedReason: null };
      }

      // 4. Missing allocation evidence and missing explicit metadata -> UNRESOLVED
      return {
        eligible: null,
        unresolvedReason: 'MISSING_SECTION_50AA_ELIGIBILITY',
      };
    }

    // HISTORICAL VERSIONS (IN_TAX_PRE_JULY_2024 and IN_TAX_POST_JULY_2024):
    // Preserved Finance Act, 2023 definition: equityAllocationPercent <= 35%
    if (histEquityAlloc !== null) {
      if (histEquityAlloc <= 35) {
        return { eligible: true, unresolvedReason: null };
      } else {
        return { eligible: false, unresolvedReason: null };
      }
    }

    // Historical fallback if debtMoneyMarketAllocationPercent is provided for historical years:
    if (debtAlloc !== null) {
      return { eligible: debtAlloc > 65.00, unresolvedReason: null };
    }

    // Fall back to explicit metadata if available:
    if (explicitFlag !== null) {
      return { eligible: explicitFlag, unresolvedReason: null };
    }

    // Units acquired on or after 2023-04-01 with neither explicit eligibility nor allocation metadata:
    return {
      eligible: null,
      unresolvedReason: 'MISSING_SECTION_50AA_ELIGIBILITY',
    };
  }

  return { eligible: false, unresolvedReason: null };
}

export function getSection50AARuleDetail(financialYear?: string): StatutorySourceDetail {
  return SECTION_50AA_FY_2026_27_RULE;
}

/**
 * Proviso to Section 48 of the Income Tax Act, 1961:
 * "Provided that no deduction shall be allowed under this section in respect of any sum
 * paid on account of securities transaction tax under Chapter VII of the Finance (No. 2) Act, 2004."
 *
 * Separates allowable transfer expenses (brokerage, stamp duty, exchange charges)
 * from non-deductible Securities Transaction Tax (STT).
 */
export function separateTransferExpenses(
  fees: Decimal | number | string = 0,
  taxes: Decimal | number | string = 0
): {
  deductibleExpenses: Decimal;
  nonDeductibleStt: Decimal;
  totalOutflow: Decimal;
} {
  const deductible = new Decimal(fees || 0);
  const nonDeductible = new Decimal(taxes || 0);
  return {
    deductibleExpenses: deductible,
    nonDeductibleStt: nonDeductible,
    totalOutflow: deductible.plus(nonDeductible),
  };
}

/**
 * Classifies a tax lot into SHORT_TERM or LONG_TERM based on asset type, acquisition date, and disposal date.
 */
export function classifyTaxLot(
  assetType: TaxAssetType,
  acquisitionDate: Date | string,
  disposalDate: Date | string,
  eligibilityContext?: TaxEligibilityContext
): {
  classification: CapitalGainClassification;
  holdingPeriodDays: number;
  holdingPeriodMonths: number;
  taxRuleVersion: TaxRuleVersionId;
  rule: AssetTaxRule;
  is112AEligible: boolean;
  resolutionStatus: TaxResolutionStatus;
  unresolvedReason: string | null;
} {
  const versionId = resolveTaxRuleVersion(disposalDate);
  const baseRule = getTaxRule(versionId, assetType);
  const rule: AssetTaxRule = { ...baseRule };
  const { days, months } = calculateHoldingPeriod(acquisitionDate, disposalDate);

  // Check if explicitly unresolved or confirmation required
  if (
    assetType === ('UNRESOLVED_TAX_CLASSIFICATION' as any) ||
    (eligibilityContext?.metadata &&
      (typeof eligibilityContext.metadata === 'object'
        ? eligibilityContext.metadata.requiresTaxClassificationConfirmation === true
        : typeof eligibilityContext.metadata === 'string' &&
          eligibilityContext.metadata.includes('"requiresTaxClassificationConfirmation":true')))
  ) {
    rule.stcgRateDescription = 'UNRESOLVED';
    rule.ltcgRateDescription = 'UNRESOLVED';
    return {
      classification: 'SHORT_TERM',
      holdingPeriodDays: days,
      holdingPeriodMonths: months,
      taxRuleVersion: versionId,
      rule,
      is112AEligible: false,
      resolutionStatus: 'UNRESOLVED_TAX_CLASSIFICATION',
      unresolvedReason: 'Asset tax classification confirmation required by user',
    };
  }

  const isEligible112a = eligibilityContext
    ? isSection112AEligible({ ...eligibilityContext, taxAssetType: assetType })
    : (assetType === 'EQUITY_LISTED' || assetType === 'EQUITY_ETF');

  // Check Section 50AA eligibility
  const s50aaContext = eligibilityContext
    ? { ...eligibilityContext, taxAssetType: assetType }
    : { taxAssetType: assetType };

  const s50aa = isSection50AAEligible(
    s50aaContext,
    acquisitionDate,
    disposalDate
  );

  // If Section 50AA evaluation returns unresolved (e.g. debt mutual fund with missing metadata):
  if (s50aa.eligible === null) {
    rule.stcgRateDescription = 'UNRESOLVED (Sec 50AA metadata missing)';
    rule.ltcgRateDescription = 'UNRESOLVED';
    return {
      classification: 'SHORT_TERM',
      holdingPeriodDays: days,
      holdingPeriodMonths: months,
      taxRuleVersion: versionId,
      rule,
      is112AEligible: false,
      resolutionStatus: 'UNRESOLVED_TAX_CLASSIFICATION',
      unresolvedReason: s50aa.unresolvedReason || 'MISSING_SECTION_50AA_ELIGIBILITY',
    };
  }

  // If Section 50AA explicitly applies:
  if (s50aa.eligible === true) {
    rule.holdingPeriodMonthsThreshold = 0;
    rule.stcgRateDescription = 'Slab Rate (Section 50AA deemed STCG)';
    rule.stcgRatePercent = null;
    rule.ltcgRateDescription = 'N/A (Section 50AA deemed STCG)';
    rule.ltcgRatePercent = null;
    rule.equityLtcgExemptionLimit = 0;
    if (assetType === 'MARKET_LINKED_DEBENTURE') {
      rule.notes = 'Section 50AA (Finance Act, 2023): Capital gains from Market Linked Debentures deemed short-term capital gains at slab rates.';
    } else if (versionId === 'IN_TAX_FY_2026_27') {
      rule.notes = `${SECTION_50AA_FY_2026_27_RULE.ruleName}. Deemed STCG at investor slab rates per statutory provisions.`;
    } else if (assetType === 'UNLISTED_BOND' || assetType === 'UNLISTED_DEBENTURE') {
      rule.notes = 'Section 50AA: Capital gains from unlisted bonds and debentures deemed short-term capital gains at slab rates.';
    } else {
      rule.notes = 'Section 50AA: Capital gains from specified mutual funds deemed short-term capital gains at slab rates.';
    }
    return {
      classification: 'SHORT_TERM',
      holdingPeriodDays: days,
      holdingPeriodMonths: months,
      taxRuleVersion: versionId,
      rule,
      is112AEligible: false,
      resolutionStatus: 'RESOLVED',
      unresolvedReason: null,
    };
  }

  // If Section 50AA explicitly does NOT apply (e.g. non-50AA or grandfathered debt MF, or unlisted debt transferred pre-July 23, 2024):
  if (s50aa.eligible === false && assetType === 'DEBT_MUTUAL_FUND') {
    const threshold = versionId === 'IN_TAX_PRE_JULY_2024' ? 36 : 24;
    rule.holdingPeriodMonthsThreshold = threshold;
    rule.notes = 'Grandfathered or non-50AA mutual fund: holding period threshold ' + threshold + ' months.';
  }

  if (s50aa.eligible === false && (assetType === 'UNLISTED_BOND' || assetType === 'UNLISTED_DEBENTURE')) {
    const threshold = versionId === 'IN_TAX_PRE_JULY_2024' ? 36 : 24;
    rule.holdingPeriodMonthsThreshold = threshold;
    if (versionId === 'IN_TAX_PRE_JULY_2024') {
      rule.stcgRateDescription = 'Slab Rate';
      rule.ltcgRateDescription = '20% with indexation (Sec 112)';
      rule.ltcgRatePercent = 20;
      rule.indexationAllowed = true;
    } else {
      rule.stcgRateDescription = 'Slab Rate';
      rule.ltcgRateDescription = '12.5% without indexation (Sec 112)';
      rule.ltcgRatePercent = 12.5;
      rule.indexationAllowed = false;
    }
    rule.notes = 'Unlisted bond/debenture not governed by Section 50AA: holding period threshold ' + threshold + ' months.';
  }

  if (s50aa.eligible === false && assetType === 'MARKET_LINKED_DEBENTURE') {
    rule.holdingPeriodMonthsThreshold = 12;
    rule.stcgRateDescription = 'Slab Rate';
    rule.ltcgRateDescription = '10% without indexation (Sec 112)';
    rule.ltcgRatePercent = 10;
    rule.indexationAllowed = false;
    rule.notes = 'Market Linked Debenture transferred prior to Section 50AA applicability (pre-April 1, 2023).';
  }

  // If equity asset is NOT eligible for Section 112A:
  if (!isEligible112a && (assetType === 'EQUITY_LISTED' || assetType === 'EQUITY_ETF' || assetType === 'EQUITY_MUTUAL_FUND')) {
    rule.stcgRateDescription = 'Slab Rate (Non-111A)';
    rule.stcgRatePercent = null;
    rule.ltcgRateDescription = '12.5% without indexation (Sec 112)';
    rule.ltcgRatePercent = 12.5;
    rule.equityLtcgExemptionLimit = 0;
  }

  // If holdingPeriodMonthsThreshold is 0, always short term (e.g. unlisted bonds under Sec 50AA)
  if (rule.holdingPeriodMonthsThreshold === 0) {
    return {
      classification: 'SHORT_TERM',
      holdingPeriodDays: days,
      holdingPeriodMonths: months,
      taxRuleVersion: versionId,
      rule,
      is112AEligible: isEligible112a,
      resolutionStatus: 'RESOLVED',
      unresolvedReason: null,
    };
  }

  // Check anniversary condition:
  // E.g., for 12 months threshold, must be held for more than 12 months (or > 365 days / anniversary date)
  const acq = new Date(acquisitionDate);
  const disp = new Date(disposalDate);

  const anniversary = new Date(acq);
  anniversary.setUTCFullYear(anniversary.getUTCFullYear() + Math.floor(rule.holdingPeriodMonthsThreshold / 12));
  anniversary.setUTCMonth(anniversary.getUTCMonth() + (rule.holdingPeriodMonthsThreshold % 12));

  // If disposal date is strictly after anniversary date, it is LONG_TERM; otherwise SHORT_TERM
  const isLongTerm = disp.getTime() > anniversary.getTime();

  return {
    classification: isLongTerm ? 'LONG_TERM' : 'SHORT_TERM',
    holdingPeriodDays: days,
    holdingPeriodMonths: months,
    taxRuleVersion: versionId,
    rule,
    is112AEligible: isEligible112a,
    resolutionStatus: 'RESOLVED',
    unresolvedReason: null,
  };
}

/**
 * Infers appropriate TaxAssetType from instrument fields if not explicitly specified.
 */
export function inferTaxAssetType(data: {
  instrumentType?: string | null;
  symbol?: string | null;
  name?: string | null;
  assetClass?: string | null;
  category?: string | null;
  taxAssetType?: string | null;
  metadata?: any;
}): TaxAssetType {
  const itype = (data.instrumentType || '').toUpperCase().trim();

  // 1. Authoritative MLD Detection:
  // The instrument's explicit MLD identity must take precedence over any stale or conflicting
  // generic taxAssetType (e.g. UNLISTED_BOND or UNLISTED_DEBENTURE).
  if (itype === 'MLD' || itype === 'MARKET_LINKED_DEBENTURE') {
    return 'MARKET_LINKED_DEBENTURE';
  }

  // 2. Explicit MLD in taxAssetType
  if (data.taxAssetType) {
    const rawTaxType = data.taxAssetType.trim().toUpperCase();
    if (rawTaxType === 'MLD' || rawTaxType === 'MARKET_LINKED_DEBENTURE') {
      return 'MARKET_LINKED_DEBENTURE';
    }
  }

  let isUnlisted = false;
  if (data.metadata) {
    try {
      const parsed = typeof data.metadata === 'string' ? JSON.parse(data.metadata) : data.metadata;
      if (parsed.isListed === false || parsed.unlisted === true || parsed.isUnlisted === true) {
        isUnlisted = true;
      }
    } catch {}
  }

  // 3. Process other explicit taxAssetType values (when not overridden by MLD)
  if (data.taxAssetType) {
    const candidate = data.taxAssetType.trim().toUpperCase();
    const valid: TaxAssetType[] = [
      'EQUITY_LISTED',
      'EQUITY_ETF',
      'EQUITY_MUTUAL_FUND',
      'DEBT_MUTUAL_FUND',
      'DEBT_OTHER',
      'UNLISTED_BOND',
      'UNLISTED_DEBENTURE',
      'MARKET_LINKED_DEBENTURE',
      'GOLD_ETF',
      'GOLD_OTHER',
      'SILVER_ETF',
      'SILVER_OTHER',
      'OTHER',
    ];
    if (valid.includes(candidate as TaxAssetType)) {
      return candidate as TaxAssetType;
    }
  }

  const textBlob = `${data.symbol || ''} ${data.name || ''} ${data.category || ''} ${data.assetClass || ''}`.toUpperCase();

  // 4. MLD from descriptive text/name if instrumentType was not explicitly marked
  if (
    textBlob.includes('MARKET LINKED DEBENTURE') ||
    textBlob.includes('MARKET-LINKED DEBENTURE') ||
    textBlob.includes(' MLD') ||
    textBlob.startsWith('MLD ') ||
    textBlob.includes('(MLD)')
  ) {
    return 'MARKET_LINKED_DEBENTURE';
  }

  if (itype === 'UNLISTED_BOND' || (itype === 'BOND' && isUnlisted) || textBlob.includes('UNLISTED BOND')) {
    return 'UNLISTED_BOND';
  }

  if (
    itype === 'UNLISTED_DEBENTURE' ||
    (itype === 'DEBENTURE' && isUnlisted) ||
    textBlob.includes('UNLISTED DEBENTURE')
  ) {
    return 'UNLISTED_DEBENTURE';
  }

  if (itype === 'STOCK') {
    return 'EQUITY_LISTED';
  }

  if (itype === 'ETF') {
    if (textBlob.includes('GOLD')) return 'GOLD_ETF';
    if (textBlob.includes('SILVER')) return 'SILVER_ETF';
    return 'EQUITY_ETF';
  }

  if (itype === 'MUTUAL_FUND') {
    if (
      textBlob.includes('DEBT') ||
      textBlob.includes('LIQUID') ||
      textBlob.includes('OVERNIGHT') ||
      textBlob.includes('MONEY MARKET') ||
      textBlob.includes('GILT')
    ) {
      return 'DEBT_MUTUAL_FUND';
    }
    return 'EQUITY_MUTUAL_FUND';
  }

  if (itype === 'GOLD' || itype === 'SGB') {
    return 'GOLD_OTHER';
  }

  if (itype === 'BOND' || itype === 'FD' || itype === 'RD') {
    return 'DEBT_OTHER';
  }

  if (textBlob.includes('GOLD')) return 'GOLD_OTHER';
  if (textBlob.includes('SILVER')) return 'SILVER_OTHER';
  if (textBlob.includes('DEBT')) return 'DEBT_OTHER';
  if (textBlob.includes('EQUITY')) return 'EQUITY_LISTED';

  return 'OTHER';
}

export const MANDATORY_TAX_DISCLAIMER =
  'Tax reports and capital gains calculations provided by this application are estimates based on your recorded transactions and Indian tax rules (including the Finance (No. 2) Act, 2024). They are for informational and planning purposes only and do not constitute official tax advice or filing certification. Tax laws are subject to specific interpretations, individual exemptions, and regulatory updates. Please verify all calculations and schedules with a qualified chartered accountant or tax professional before filing your returns.';

/**
 * Returns the current Indian Financial Year string (e.g. "FY 2024-25")
 */
export function getCurrentIndianFinancialYear(): string {
  return getFinancialYearForDate(new Date());
}

/**
 * Returns the Section 112A equity LTCG exemption limit for a financial year.
 * FY 2024-25 and later: ₹1,25,000
 * Prior financial years: ₹1,00,000
 */
export function getLtcgExemptionLimit(financialYear: string): Decimal {
  // Extract starting year: e.g. "FY 2024-25" -> 2024
  const match = financialYear.match(/\d{4}/);
  if (match) {
    const startYear = parseInt(match[0], 10);
    if (startYear >= 2024) {
      return new Decimal(125000);
    }
  }
  return new Decimal(100000);
}



import Decimal from 'decimal.js';
import { getRawPgClient, executeTransaction } from '../db/index.ts';
import {
  TaxAssetType,
  TaxAssetClass,
  CapitalGainClassification,
  TaxRuleVersionId,
  classifyTaxLot,
  getFinancialYearForDate,
  inferTaxAssetType,
  separateTransferExpenses,
  TaxEligibilityContext,
} from '../utils/tax-rules.ts';

export interface BuyLotState {
  buyTransactionId: string;
  acquisitionDate: Date;
  initialQuantity: Decimal;
  remainingQuantity: Decimal;
  price: Decimal;
  unitBuyAllowableAcquisitionExpenses: Decimal;
  unitBuyStt: Decimal;
  sourceTransactionId?: string;
  corporateActionId?: string;
}

export interface GeneratedTaxRealization {
  userId: string;
  investmentAccountId: string;
  instrumentId: string;
  sellTransactionId: string;
  buyTransactionId: string | null;
  lotIndex: number;
  matchedQuantity: Decimal;
  acquisitionDate: Date;
  disposalDate: Date;
  acquisitionPrice: Decimal;
  acquisitionExpenses: Decimal;
  acquisitionCost: Decimal;
  disposalPrice: Decimal;
  costBasis: Decimal;
  saleProceeds: Decimal;
  transferExpenses: Decimal;
  applicableFees: Decimal;
  deductibleExpenses: Decimal;
  nonDeductibleStt: Decimal;
  realizedGain: Decimal;
  holdingPeriodDays: number;
  classification: CapitalGainClassification;
  taxAssetType: TaxAssetType;
  assetClass: TaxAssetClass;
  taxYear: string;
  taxRuleVersion: TaxRuleVersionId;
  applicableTaxRate: string;
  resolutionStatus: 'RESOLVED' | 'UNRESOLVED_ACQUISITION' | 'UNRESOLVED_TAX_CLASSIFICATION';
  unresolvedReason: string | null;
}

export interface OpenFifoLot {
  investmentAccountId: string;
  instrumentId: string;
  buyTransactionId: string;
  acquisitionDate: Date;
  initialQuantity: Decimal;
  remainingQuantity: Decimal;
  price: Decimal;
  costBasis: Decimal;
  unitBuyAllowableAcquisitionExpenses: Decimal;
  unitBuyStt: Decimal;
  sourceTransactionId?: string;
  corporateActionId?: string;
}

/**
 * PHASE 10.1 ACCOUNTING CONTRACT:
 * 
 * 1. Tax Realized Gain (TaxEngineService):
 *    - Strictly authoritative for Indian Income Tax Act capital gains (Sections 45, 48, 50AA, 111A, 112, 112A).
 *    - Employs deterministic First-In-First-Out (FIFO) lot allocation.
 *    - Adjusts lot cost basis & quantities across corporate actions (SPLIT, REVERSE_SPLIT, BONUS nil-cost under Sec 55(2)(aa)).
 *    - Governs STCG vs LTCG classification, statutory holding periods, and tax schedules.
 * 
 * 2. Portfolio Realized P&L (InvestmentHoldingsService / PortfolioService):
 *    - Employs weighted-average cost accounting (standard Indian portfolio book accounting).
 *    - Cost basis sold is determined by: quantitySold * currentAverageCost.
 *    - Governs portfolio book value, unrealized P&L, realized P&L, capital P&L, and XIRR.
 * 
 * 3. Corporate Action Consistency & Invariants:
 *    - For any sequence of BUY, SPLIT, REVERSE_SPLIT, BONUS, and SELL:
 *      a) Total quantity sold matches identically across Portfolio and Tax layers.
 *      b) Total remaining quantity matches identically: Sum(Open FIFO Lots) === InvestmentHoldings.quantity.
 *      c) Realized gain may differ solely due to FIFO lot cost selection vs. weighted-average book cost.
 *      d) Portfolio Realized P&L is NEVER represented or labeled as Tax Capital Gain.
 */
export class TaxEngineService {
  /**
   * Deterministically calculates both tax realizations (closed lots) and remaining open FIFO lots
   * for a user without persisting them to the database.
   */
  static async simulateFifoMatching(
    userId: string,
    client: any
  ): Promise<{
    realizations: GeneratedTaxRealization[];
    openLots: OpenFifoLot[];
  }> {
    // 1. Fetch all investment instruments for this user to get taxonomy & classification
    const instrumentsRes = await client.query(
      `SELECT id, instrument_type as "instrumentType", symbol, name, asset_class as "assetClass",
              category, tax_asset_type as "taxAssetType",
              is_equity_eligible_112a as "isEquityEligible112a",
              stt_paid as "sttPaid",
              metadata
       FROM investment_instruments
       WHERE user_id = $1`,
      [userId]
    );

    const instrumentInfoMap = new Map<string, {
      taxAssetType: TaxAssetType;
      eligibility: TaxEligibilityContext;
    }>();

    for (const row of instrumentsRes.rows) {
      let metaObj: any = {};
      if (typeof row.metadata === 'string') {
        try {
          metaObj = JSON.parse(row.metadata);
        } catch {
          metaObj = {};
        }
      } else if (row.metadata && typeof row.metadata === 'object') {
        metaObj = row.metadata;
      }

      const taxType = inferTaxAssetType({
        instrumentType: row.instrumentType,
        symbol: row.symbol,
        name: row.name,
        assetClass: row.assetClass,
        category: row.category,
        taxAssetType: row.taxAssetType,
        metadata: metaObj,
      });

      instrumentInfoMap.set(row.id, {
        taxAssetType: taxType,
        eligibility: {
          taxAssetType: taxType,
          instrumentType: row.instrumentType,
          assetClass: row.assetClass,
          isEquityEligible112a:
            row.isEquityEligible112a !== null && row.isEquityEligible112a !== undefined
              ? row.isEquityEligible112a
              : metaObj.isEquityEligible112a,
          sttPaid: row.sttPaid !== null && row.sttPaid !== undefined ? row.sttPaid : metaObj.sttPaid,
          section50AAEligible: metaObj.section50AAEligible !== undefined ? metaObj.section50AAEligible : undefined,
          debtMoneyMarketAllocationPercent:
            metaObj.debtMoneyMarketAllocationPercent !== undefined
              ? metaObj.debtMoneyMarketAllocationPercent
              : (metaObj.debtAllocationPercent !== undefined ? metaObj.debtAllocationPercent : undefined),
          qualifyingSpecifiedFundAllocationPercent:
            metaObj.qualifyingSpecifiedFundAllocationPercent !== undefined
              ? metaObj.qualifyingSpecifiedFundAllocationPercent
              : undefined,
          allocationMeasurementMethod:
            metaObj.allocationMeasurementMethod !== undefined ? metaObj.allocationMeasurementMethod : undefined,
          equityAllocationPercent:
            metaObj.equityAllocationPercent !== undefined ? metaObj.equityAllocationPercent : undefined,
          metadata: metaObj,
        },
      });
    }

    // 2. Fetch all corporate actions for this user to enrich corporate action parameters
    const caRes = await client.query(
      `SELECT id, action_type as "actionType",
              source_instrument_id as "sourceInstrumentId",
              target_instrument_id as "targetInstrumentId",
              ratio_numerator::text as "ratioNumerator",
              ratio_denominator::text as "ratioDenominator",
              allocation_percent::text as "allocationPercent",
              fractional_handling as "fractionalHandling",
              cash_in_lieu_price::text as "cashInLieuPrice",
              status, effective_date as "effectiveDate",
              metadata
       FROM corporate_actions
       WHERE user_id = $1`,
      [userId]
    );
    const caMap = new Map<string, any>();
    for (const ca of caRes.rows) {
      caMap.set(ca.id, ca);
    }

    // 3. Fetch all investment transactions for this user across all relevant transaction types
    // Ordered strictly chronologically: transaction_date ASC, created_at ASC, id ASC
    const txRes = await client.query(
      `SELECT id, investment_account_id as "investmentAccountId", instrument_id as "instrumentId",
              transaction_type as "transactionType", transaction_date as "transactionDate",
              quantity::text as "quantity", price::text as "price",
              gross_amount::text as "grossAmount", net_amount::text as "netAmount",
              fees::text as "fees", taxes::text as "taxes", created_at as "createdAt",
              metadata, corporate_action_id as "corporateActionId"
       FROM investment_transactions
       WHERE user_id = $1 AND transaction_type IN ('BUY', 'SELL', 'BONUS', 'SPLIT', 'RIGHTS_ISSUE', 'RIGHTS_SUBSCRIPTION', 'MERGER', 'DEMERGER', 'SPIN_OFF')
       ORDER BY DATE(transaction_date) ASC,
         CASE transaction_type 
           WHEN 'BUY' THEN 1 
           WHEN 'RIGHTS_ISSUE' THEN 1
           WHEN 'RIGHTS_SUBSCRIPTION' THEN 1
           WHEN 'BONUS' THEN 2 
           WHEN 'SPLIT' THEN 2 
           WHEN 'MERGER' THEN 2
           WHEN 'DEMERGER' THEN 2
           WHEN 'SPIN_OFF' THEN 2
           WHEN 'SELL' THEN 3 
           ELSE 4 
         END ASC,
         transaction_date ASC, created_at ASC, id ASC`,
      [userId]
    );

    // 4. Group transactions by account (FIFO and corporate actions are tracked per investment account)
    const groupedByAccount = new Map<string, any[]>();
    for (const tx of txRes.rows) {
      if (!groupedByAccount.has(tx.investmentAccountId)) {
        groupedByAccount.set(tx.investmentAccountId, []);
      }
      groupedByAccount.get(tx.investmentAccountId)!.push(tx);
    }

    const realizationsToInsert: GeneratedTaxRealization[] = [];
    const openLots: OpenFifoLot[] = [];

    // 5. Perform FIFO lot matching and corporate action lot transformations for each account
    for (const [investmentAccountId, txList] of groupedByAccount.entries()) {
      const lotsByInstrument = new Map<string, BuyLotState[]>();
      const processedCorporateActions = new Set<string>();

      for (const tx of txList) {
        const qty = new Decimal(tx.quantity || '0');
        const price = new Decimal(tx.price || '0');
        const txDate = new Date(tx.transactionDate);
        const instInfo = instrumentInfoMap.get(tx.instrumentId) || {
          taxAssetType: 'EQUITY_LISTED',
          eligibility: { taxAssetType: 'EQUITY_LISTED' },
        };
        const taxAssetType: TaxAssetType = instInfo.taxAssetType;

        // Section 48 transfer expenses separation:
        const expenseBreakdown = separateTransferExpenses(tx.fees || '0', tx.taxes || '0');

        if (tx.transactionType === 'BUY' || tx.transactionType === 'RIGHTS_ISSUE' || tx.transactionType === 'RIGHTS_SUBSCRIPTION') {
          if (qty.gt(0)) {
            const unitBuyAllowableAcquisitionExpenses = qty.gt(0)
              ? expenseBreakdown.deductibleExpenses.dividedBy(qty)
              : new Decimal(0);
            const unitBuyStt = qty.gt(0)
              ? expenseBreakdown.nonDeductibleStt.dividedBy(qty)
              : new Decimal(0);

            let lots = lotsByInstrument.get(tx.instrumentId);
            if (!lots) {
              lots = [];
              lotsByInstrument.set(tx.instrumentId, lots);
            }
            lots.push({
              buyTransactionId: tx.id,
              acquisitionDate: txDate,
              initialQuantity: qty,
              remainingQuantity: qty,
              price,
              unitBuyAllowableAcquisitionExpenses,
              unitBuyStt,
              sourceTransactionId: tx.id,
            });
          }
        } else if (tx.transactionType === 'BONUS') {
          // Bonus Shares (Section 55(2)(aa)): nil cost of acquisition (₹0)
          if (qty.gt(0)) {
            let lots = lotsByInstrument.get(tx.instrumentId);
            if (!lots) {
              lots = [];
              lotsByInstrument.set(tx.instrumentId, lots);
            }
            lots.push({
              buyTransactionId: tx.id,
              acquisitionDate: txDate,
              initialQuantity: qty,
              remainingQuantity: qty,
              price: new Decimal(0),
              unitBuyAllowableAcquisitionExpenses: new Decimal(0),
              unitBuyStt: new Decimal(0),
              sourceTransactionId: tx.id,
            });
          }
        } else if (tx.transactionType === 'SPLIT') {
          // Stock Split / Reverse Stock Split:
          // Adjusts quantities and unit cost of all active open lots proportionally,
          // preserving original acquisition dates, buy transaction IDs, and total cost basis.
          let lots = lotsByInstrument.get(tx.instrumentId);
          if (lots && lots.length > 0) {
            let multiplier = new Decimal(1);
            if (tx.metadata) {
              try {
                const meta = typeof tx.metadata === 'string' ? JSON.parse(tx.metadata) : tx.metadata;
                if (meta.ratioNumerator && meta.ratioDenominator) {
                  multiplier = new Decimal(meta.ratioNumerator).dividedBy(new Decimal(meta.ratioDenominator));
                } else if (meta.multiplier) {
                  multiplier = new Decimal(meta.multiplier);
                }
              } catch {
                multiplier = new Decimal(1);
              }
            } else if (qty.gt(0)) {
              const totalOpenQty = lots.reduce((sum, lot) => sum.plus(lot.remainingQuantity), new Decimal(0));
              if (totalOpenQty.gt(0)) {
                multiplier = qty.dividedBy(totalOpenQty);
              }
            }

            if (multiplier.gt(0) && !multiplier.eq(1)) {
              for (const lot of lots) {
                lot.initialQuantity = lot.initialQuantity.times(multiplier);
                lot.remainingQuantity = lot.remainingQuantity.times(multiplier);
                lot.price = lot.price.dividedBy(multiplier);
                lot.unitBuyAllowableAcquisitionExpenses = lot.unitBuyAllowableAcquisitionExpenses.dividedBy(multiplier);
                lot.unitBuyStt = lot.unitBuyStt.dividedBy(multiplier);
              }
            }
          }
        } else if (tx.transactionType === 'MERGER') {
          // MERGER FIFO MIGRATION:
          // Extinguishes parent lots and creates target lots according to exchange ratio.
          // Preserves:
          // 1. Total cost basis (minus any explicit cash-in-lieu payout)
          // 2. Original acquisition date (Section 11)
          // 3. Original lot identity / traceability (Section 12)
          // 4. Deterministic FIFO ordering across multiple parent lots (Section 6)
          const caKey = tx.corporateActionId ? `${investmentAccountId}:${tx.corporateActionId}` : null;
          if (caKey && processedCorporateActions.has(caKey)) {
            continue;
          }
          if (caKey) {
            processedCorporateActions.add(caKey);
          }

          let meta: any = {};
          try {
            meta = typeof tx.metadata === 'string' ? JSON.parse(tx.metadata) : (tx.metadata || {});
          } catch {
            meta = {};
          }

          const ca = tx.corporateActionId ? caMap.get(tx.corporateActionId) : null;
          const sourceInstrumentId = meta.sourceInstrumentId || ca?.sourceInstrumentId || (meta.direction === 'OUT' ? tx.instrumentId : null);
          const targetInstrumentId = meta.targetInstrumentId || ca?.targetInstrumentId || (meta.direction === 'IN' ? tx.instrumentId : null);

          if (!sourceInstrumentId || !targetInstrumentId) {
            continue;
          }

          const sourceLots = lotsByInstrument.get(sourceInstrumentId) || [];
          if (sourceLots.length === 0) {
            continue;
          }

          const num = new Decimal(meta.ratioNumerator || ca?.ratioNumerator || 1);
          const den = new Decimal(meta.ratioDenominator || ca?.ratioDenominator || 1);
          const fracMode = meta.fractionalHandling || ca?.fractionalHandling || 'ROUND_DOWN';
          const cilPrice = new Decimal(meta.cashInLieuPrice || ca?.cashInLieuPrice || 0);

          const totalSourceQty = sourceLots.reduce((sum, l) => sum.plus(l.remainingQuantity), new Decimal(0));
          const totalSourceBasis = sourceLots.reduce(
            (sum, l) => sum.plus(l.remainingQuantity.times(l.price).plus(l.remainingQuantity.times(l.unitBuyAllowableAcquisitionExpenses))),
            new Decimal(0)
          );

          const totalTargetEntitlement = totalSourceQty.times(num).dividedBy(den);
          const floorShares = totalTargetEntitlement.floor();
          const fracShares = totalTargetEntitlement.minus(floorShares);

          let totalCilAmount = new Decimal(0);
          if (meta.cashInLieuAmount !== undefined && meta.cashInLieuAmount !== null && String(meta.cashInLieuAmount).trim() !== '') {
            totalCilAmount = new Decimal(meta.cashInLieuAmount);
          } else if (fracMode === 'CASH_IN_LIEU' && fracShares.gt(0)) {
            totalCilAmount = fracShares.times(cilPrice).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
          }

          let totalTargetQty = floorShares;
          if (meta.targetQuantity !== undefined && meta.targetQuantity !== null && String(meta.targetQuantity).trim() !== '') {
            totalTargetQty = new Decimal(meta.targetQuantity);
          } else if (fracMode === 'REJECT') {
            totalTargetQty = totalTargetEntitlement;
          } else if (fracMode === 'ROUND_NEAREST') {
            totalTargetQty = totalTargetEntitlement.round();
          } else {
            totalTargetQty = floorShares;
          }

          let targetLots = lotsByInstrument.get(targetInstrumentId);
          if (!targetLots) {
            targetLots = [];
            lotsByInstrument.set(targetInstrumentId, targetLots);
          }

          let accumulatedTargetQty = new Decimal(0);
          let accumulatedCilAmount = new Decimal(0);
          for (let i = 0; i < sourceLots.length; i++) {
            const lot = sourceLots[i];
            const isLast = i === sourceLots.length - 1;

            let lotTargetQty: Decimal;
            if (isLast) {
              lotTargetQty = Decimal.max(0, totalTargetQty.minus(accumulatedTargetQty));
            } else if (fracShares.isZero() && totalTargetQty.eq(totalTargetEntitlement)) {
              lotTargetQty = lot.remainingQuantity.times(num).dividedBy(den);
              accumulatedTargetQty = accumulatedTargetQty.plus(lotTargetQty);
            } else if (totalSourceQty.gt(0)) {
              lotTargetQty = totalTargetQty.times(lot.remainingQuantity).dividedBy(totalSourceQty).floor();
              accumulatedTargetQty = accumulatedTargetQty.plus(lotTargetQty);
            } else {
              lotTargetQty = new Decimal(0);
            }

            const lotCost = lot.remainingQuantity.times(lot.price);
            const lotExpenses = lot.remainingQuantity.times(lot.unitBuyAllowableAcquisitionExpenses);
            const lotBasis = lotCost.plus(lotExpenses);
            const lotStt = lot.remainingQuantity.times(lot.unitBuyStt);

            let lotCilShare = new Decimal(0);
            if (totalCilAmount.gt(0) && totalSourceBasis.gt(0)) {
              if (isLast) {
                lotCilShare = Decimal.max(0, totalCilAmount.minus(accumulatedCilAmount));
              } else {
                lotCilShare = totalCilAmount.times(lotBasis).dividedBy(totalSourceBasis).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
                accumulatedCilAmount = accumulatedCilAmount.plus(lotCilShare);
              }
            }

            const transferredBasis = Decimal.max(0, lotBasis.minus(lotCilShare));
            const transferredCost = Decimal.max(
              0,
              lotBasis.gt(0) ? lotCost.minus(lotCilShare.times(lotCost).dividedBy(lotBasis)) : new Decimal(0)
            );
            const transferredExpenses = Decimal.max(0, transferredBasis.minus(transferredCost));

            const newPrice = lotTargetQty.gt(0) ? transferredCost.dividedBy(lotTargetQty) : new Decimal(0);
            const newUnitExpenses = lotTargetQty.gt(0) ? transferredExpenses.dividedBy(lotTargetQty) : new Decimal(0);
            const newUnitStt = lotTargetQty.gt(0) ? lotStt.dividedBy(lotTargetQty) : new Decimal(0);

            if (lotTargetQty.gt(0)) {
              targetLots.push({
                buyTransactionId: lot.buyTransactionId,
                acquisitionDate: lot.acquisitionDate, // SECTION 11: Preserved from source lot!
                initialQuantity: lotTargetQty,
                remainingQuantity: lotTargetQty,
                price: newPrice,
                unitBuyAllowableAcquisitionExpenses: newUnitExpenses,
                unitBuyStt: newUnitStt,
                sourceTransactionId: lot.buyTransactionId,
                corporateActionId: tx.corporateActionId || undefined,
              });
            }
          }

          // Extinguish parent source lots in merger
          lotsByInstrument.set(sourceInstrumentId, []);
        } else if (tx.transactionType === 'DEMERGER' || tx.transactionType === 'SPIN_OFF') {
          // DEMERGER & SPIN-OFF BASIS ALLOCATION:
          // Carves out allocated percentage of tax basis to newly issued target shares,
          // preserving the remaining basis in the parent shares.
          // Preserves:
          // 1. Total source tax basis == Parent resulting basis + New security resulting basis (Section 13)
          // 2. Original acquisition date for both Parent and Target lots (Section 11)
          // 3. FIFO ordering across multiple lots (Section 8)
          // 4. Original-lot identity & source transaction ID (Section 12)
          const caKey = tx.corporateActionId ? `${investmentAccountId}:${tx.corporateActionId}` : null;
          if (caKey && processedCorporateActions.has(caKey)) {
            continue;
          }
          if (caKey) {
            processedCorporateActions.add(caKey);
          }

          let meta: any = {};
          try {
            meta = typeof tx.metadata === 'string' ? JSON.parse(tx.metadata) : (tx.metadata || {});
          } catch {
            meta = {};
          }

          const ca = tx.corporateActionId ? caMap.get(tx.corporateActionId) : null;
          const sourceInstrumentId = meta.sourceInstrumentId || ca?.sourceInstrumentId || (meta.role === 'PARENT' ? tx.instrumentId : null);
          const targetInstrumentId = meta.targetInstrumentId || ca?.targetInstrumentId || (meta.role === 'TARGET' ? tx.instrumentId : null);

          if (!sourceInstrumentId || !targetInstrumentId) {
            continue;
          }

          const sourceLots = lotsByInstrument.get(sourceInstrumentId) || [];
          if (sourceLots.length === 0) {
            continue;
          }

          const allocPercent = new Decimal(meta.allocationPercent || ca?.allocationPercent || 0);
          const num = new Decimal(meta.ratioNumerator || ca?.ratioNumerator || 1);
          const den = new Decimal(meta.ratioDenominator || ca?.ratioDenominator || 1);
          const fracMode = meta.fractionalHandling || ca?.fractionalHandling || 'ROUND_DOWN';
          const cilPrice = new Decimal(meta.cashInLieuPrice || ca?.cashInLieuPrice || 0);

          const totalSourceQty = sourceLots.reduce((sum, l) => sum.plus(l.remainingQuantity), new Decimal(0));
          const totalSourceBasis = sourceLots.reduce(
            (sum, l) => sum.plus(l.remainingQuantity.times(l.price).plus(l.remainingQuantity.times(l.unitBuyAllowableAcquisitionExpenses))),
            new Decimal(0)
          );

          const totalTargetEntitlement = totalSourceQty.times(num).dividedBy(den);
          const floorShares = totalTargetEntitlement.floor();
          const fracShares = totalTargetEntitlement.minus(floorShares);

          let totalCilAmount = new Decimal(0);
          if (meta.cashInLieuAmount !== undefined && meta.cashInLieuAmount !== null && String(meta.cashInLieuAmount).trim() !== '') {
            totalCilAmount = new Decimal(meta.cashInLieuAmount);
          } else if (meta.cashMovementAmount !== undefined && meta.cashMovementAmount !== null && String(meta.cashMovementAmount).trim() !== '') {
            totalCilAmount = new Decimal(meta.cashMovementAmount);
          } else if (fracMode === 'CASH_IN_LIEU' && fracShares.gt(0)) {
            totalCilAmount = fracShares.times(cilPrice).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
          }

          let totalTargetQty = floorShares;
          if (meta.targetQuantity !== undefined && meta.targetQuantity !== null && String(meta.targetQuantity).trim() !== '') {
            totalTargetQty = new Decimal(meta.targetQuantity);
          } else if (fracMode === 'REJECT') {
            totalTargetQty = totalTargetEntitlement;
          } else if (fracMode === 'ROUND_NEAREST') {
            totalTargetQty = totalTargetEntitlement.round();
          } else {
            totalTargetQty = floorShares;
          }

          let targetLots = lotsByInstrument.get(targetInstrumentId);
          if (!targetLots) {
            targetLots = [];
            lotsByInstrument.set(targetInstrumentId, targetLots);
          }

          const parentRetainedPercent = new Decimal(100).minus(allocPercent);
          const totalRawTargetBasis = totalSourceBasis.times(allocPercent).dividedBy(100);
          let accumulatedTargetQty = new Decimal(0);
          let accumulatedCilAmount = new Decimal(0);

          for (let i = 0; i < sourceLots.length; i++) {
            const lot = sourceLots[i];
            const isLast = i === sourceLots.length - 1;

            let lotTargetQty: Decimal;
            if (isLast) {
              lotTargetQty = Decimal.max(0, totalTargetQty.minus(accumulatedTargetQty));
            } else if (fracShares.isZero() && totalTargetQty.eq(totalTargetEntitlement)) {
              lotTargetQty = lot.remainingQuantity.times(num).dividedBy(den);
              accumulatedTargetQty = accumulatedTargetQty.plus(lotTargetQty);
            } else if (totalSourceQty.gt(0)) {
              lotTargetQty = totalTargetQty.times(lot.remainingQuantity).dividedBy(totalSourceQty).floor();
              accumulatedTargetQty = accumulatedTargetQty.plus(lotTargetQty);
            } else {
              lotTargetQty = new Decimal(0);
            }

            const lotCost = lot.remainingQuantity.times(lot.price);
            const lotExpenses = lot.remainingQuantity.times(lot.unitBuyAllowableAcquisitionExpenses);
            const lotBasis = lotCost.plus(lotExpenses);
            const lotStt = lot.remainingQuantity.times(lot.unitBuyStt);

            const rawTargetCost = lotCost.times(allocPercent).dividedBy(100);
            const rawTargetExpenses = lotExpenses.times(allocPercent).dividedBy(100);
            const rawTargetBasis = rawTargetCost.plus(rawTargetExpenses);

            let lotCilShare = new Decimal(0);
            if (totalCilAmount.gt(0) && rawTargetBasis.gt(0) && totalRawTargetBasis.gt(0)) {
              if (isLast) {
                lotCilShare = Decimal.max(0, totalCilAmount.minus(accumulatedCilAmount));
              } else {
                lotCilShare = totalCilAmount.times(rawTargetBasis).dividedBy(totalRawTargetBasis).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
                accumulatedCilAmount = accumulatedCilAmount.plus(lotCilShare);
              }
            }

            const targetBasis = Decimal.max(0, rawTargetBasis.minus(lotCilShare));
            const targetCost = Decimal.max(
              0,
              rawTargetBasis.gt(0) ? rawTargetCost.minus(lotCilShare.times(rawTargetCost).dividedBy(rawTargetBasis)) : new Decimal(0)
            );
            const targetExpenses = Decimal.max(0, targetBasis.minus(targetCost));

            const targetUnitPrice = lotTargetQty.gt(0) ? targetCost.dividedBy(lotTargetQty) : new Decimal(0);
            const targetUnitExpenses = lotTargetQty.gt(0) ? targetExpenses.dividedBy(lotTargetQty) : new Decimal(0);
            const targetUnitStt = lotTargetQty.gt(0) ? lotStt.times(allocPercent).dividedBy(100).dividedBy(lotTargetQty) : new Decimal(0);

            // Update parent lot: quantity is retained, unit basis scaled to parentRetainedPercent
            lot.price = lot.remainingQuantity.gt(0)
              ? lotCost.times(parentRetainedPercent).dividedBy(100).dividedBy(lot.remainingQuantity)
              : new Decimal(0);
            lot.unitBuyAllowableAcquisitionExpenses = lot.remainingQuantity.gt(0)
              ? lotExpenses.times(parentRetainedPercent).dividedBy(100).dividedBy(lot.remainingQuantity)
              : new Decimal(0);
            lot.unitBuyStt = lot.remainingQuantity.gt(0)
              ? lotStt.times(parentRetainedPercent).dividedBy(100).dividedBy(lot.remainingQuantity)
              : new Decimal(0);

            if (lotTargetQty.gt(0)) {
              targetLots.push({
                buyTransactionId: lot.buyTransactionId,
                acquisitionDate: lot.acquisitionDate, // SECTION 11: Original source lot date!
                initialQuantity: lotTargetQty,
                remainingQuantity: lotTargetQty,
                price: targetUnitPrice,
                unitBuyAllowableAcquisitionExpenses: targetUnitExpenses,
                unitBuyStt: targetUnitStt,
                sourceTransactionId: lot.buyTransactionId,
                corporateActionId: tx.corporateActionId || undefined,
              });
            }
          }
        } else if (tx.transactionType === 'SELL') {
          let sellLots = lotsByInstrument.get(tx.instrumentId) || [];
          let sellRemainingQty = qty;
          const unitSellAllowableTransferExpenses = sellRemainingQty.gt(0)
            ? expenseBreakdown.deductibleExpenses.dividedBy(sellRemainingQty)
            : new Decimal(0);
          const unitSellStt = sellRemainingQty.gt(0)
            ? expenseBreakdown.nonDeductibleStt.dividedBy(sellRemainingQty)
            : new Decimal(0);
          let lotIndex = 0;

          while (sellRemainingQty.gt(0) && sellLots.length > 0) {
            const currentLot = sellLots[0];
            const matchQty = Decimal.min(sellRemainingQty, currentLot.remainingQuantity);

            if (matchQty.gt(0)) {
              const classificationResult = classifyTaxLot(
                taxAssetType,
                currentLot.acquisitionDate,
                txDate,
                instInfo.eligibility
              );

              // Section 48 cost of acquisition:
              // acquisitionCost = quantity * purchasePrice
              // costBasis = acquisitionCost + allowable acquisition expenses (brokerage, stamp duty on purchase)
              const acquisitionExpenses = matchQty.times(currentLot.unitBuyAllowableAcquisitionExpenses);
              const acquisitionCost = matchQty.times(currentLot.price);
              const costBasis = acquisitionCost.plus(acquisitionExpenses);

              // Full value of consideration:
              // saleProceeds = quantity * salePrice
              const saleProceeds = matchQty.times(price);

              // Section 48(i) allowable transfer expenses:
              const transferExpenses = matchQty.times(unitSellAllowableTransferExpenses);
              const applicableFees = acquisitionExpenses.plus(transferExpenses);

              // Section 48 Proviso: STT remains strictly non-deductible
              const nonDeductibleStt = matchQty
                .times(currentLot.unitBuyStt)
                .plus(matchQty.times(unitSellStt));

              // Realized capital gain under Section 48:
              let realizedGain: Decimal;
              if (classificationResult.resolutionStatus === 'UNRESOLVED_TAX_CLASSIFICATION') {
                realizedGain = new Decimal(0);
              } else {
                realizedGain = saleProceeds.minus(costBasis).minus(transferExpenses);
              }

              const taxYear = getFinancialYearForDate(txDate);
              const applicableTaxRate =
                classificationResult.resolutionStatus === 'UNRESOLVED_TAX_CLASSIFICATION'
                  ? 'UNRESOLVED'
                  : classificationResult.classification === 'LONG_TERM'
                  ? classificationResult.rule.ltcgRateDescription
                  : classificationResult.rule.stcgRateDescription;

              realizationsToInsert.push({
                userId,
                investmentAccountId,
                instrumentId: tx.instrumentId,
                sellTransactionId: tx.id,
                buyTransactionId: currentLot.buyTransactionId,
                lotIndex,
                matchedQuantity: matchQty,
                acquisitionDate: currentLot.acquisitionDate,
                disposalDate: txDate,
                acquisitionPrice: currentLot.price,
                acquisitionExpenses: acquisitionExpenses.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
                acquisitionCost: acquisitionCost.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
                disposalPrice: price,
                costBasis: costBasis.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
                saleProceeds: saleProceeds.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
                transferExpenses: transferExpenses.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
                applicableFees: applicableFees.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
                deductibleExpenses: transferExpenses.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
                nonDeductibleStt: nonDeductibleStt.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
                realizedGain: realizedGain.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
                holdingPeriodDays: classificationResult.holdingPeriodDays,
                classification: classificationResult.classification,
                taxAssetType,
                assetClass: classificationResult.rule.assetClass,
                taxYear,
                taxRuleVersion: classificationResult.taxRuleVersion,
                applicableTaxRate,
                resolutionStatus: classificationResult.resolutionStatus,
                unresolvedReason: classificationResult.unresolvedReason,
              });

              lotIndex += 1;
              sellRemainingQty = sellRemainingQty.minus(matchQty);
              currentLot.remainingQuantity = currentLot.remainingQuantity.minus(matchQty);

              if (currentLot.remainingQuantity.isZero() || currentLot.remainingQuantity.lt(0.00000001)) {
                sellLots.shift();
              }
            } else {
              break;
            }
          }

          // If sell quantity remains unallocated due to missing historical buy record:
          // Mark as UNRESOLVED_ACQUISITION
          if (sellRemainingQty.gt(0.00000001)) {
            const classificationResult = classifyTaxLot(
              taxAssetType,
              txDate,
              txDate,
              instInfo.eligibility
            );
            const saleProceeds = sellRemainingQty.times(price);
            const transferExpenses = sellRemainingQty.times(unitSellAllowableTransferExpenses);
            const nonDeductibleStt = sellRemainingQty.times(unitSellStt);
            const taxYear = getFinancialYearForDate(txDate);

            realizationsToInsert.push({
              userId,
              investmentAccountId,
              instrumentId: tx.instrumentId,
              sellTransactionId: tx.id,
              buyTransactionId: null,
              lotIndex,
              matchedQuantity: sellRemainingQty,
              acquisitionDate: txDate,
              disposalDate: txDate,
              acquisitionPrice: new Decimal(0),
              acquisitionExpenses: new Decimal(0),
              acquisitionCost: new Decimal(0),
              disposalPrice: price,
              costBasis: new Decimal(0),
              saleProceeds: saleProceeds.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
              transferExpenses: transferExpenses.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
              applicableFees: transferExpenses.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
              deductibleExpenses: transferExpenses.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
              nonDeductibleStt: nonDeductibleStt.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
              realizedGain: new Decimal(0),
              holdingPeriodDays: 0,
              classification: 'SHORT_TERM',
              taxAssetType,
              assetClass: classificationResult.rule.assetClass,
              taxYear,
              taxRuleVersion: classificationResult.taxRuleVersion,
              applicableTaxRate: 'UNRESOLVED',
              resolutionStatus: 'UNRESOLVED_ACQUISITION',
              unresolvedReason:
                'No matching acquisition lot found for sell transaction. Record prior purchase lot to determine cost basis and capital gain.',
            });
          }
        }
      }

      // Collect remaining active open FIFO lots across all instruments for this account
      for (const [instId, lots] of lotsByInstrument.entries()) {
        for (const lot of lots) {
          if (lot.remainingQuantity.gt(0.00000001)) {
            const lotAcquisitionExpenses = lot.remainingQuantity.times(lot.unitBuyAllowableAcquisitionExpenses);
            const lotCostBasis = lot.remainingQuantity.times(lot.price).plus(lotAcquisitionExpenses);
            openLots.push({
              investmentAccountId,
              instrumentId: instId,
              buyTransactionId: lot.buyTransactionId,
              acquisitionDate: lot.acquisitionDate,
              initialQuantity: lot.initialQuantity,
              remainingQuantity: lot.remainingQuantity,
              price: lot.price,
              costBasis: lotCostBasis.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
              unitBuyAllowableAcquisitionExpenses: lot.unitBuyAllowableAcquisitionExpenses,
              unitBuyStt: lot.unitBuyStt,
              sourceTransactionId: lot.sourceTransactionId,
              corporateActionId: lot.corporateActionId,
            });
          }
        }
      }
    }

    return { realizations: realizationsToInsert, openLots };
  }

  /**
   * Deterministically replays and matches all BUY and SELL transactions for a user
   * using First-In-First-Out (FIFO) cost-basis matching.
   * 
   * Strict Tenant Isolation: scoped solely to the provided userId.
   * Atomic & Idempotent: replaces user's tax_realizations safely.
   */
  static async replayUserTaxRealizations(userId: string, externalClient?: any): Promise<GeneratedTaxRealization[]> {
    if (!userId) {
      throw new Error('TaxEngineService: userId is required for replay.');
    }

    const runReplay = async (client: any): Promise<GeneratedTaxRealization[]> => {
      const { realizations } = await this.simulateFifoMatching(userId, client);

      // Safely replace user's tax_realizations atomically
      await client.query(`DELETE FROM tax_realizations WHERE user_id = $1`, [userId]);

      if (realizations.length > 0) {
        // Insert in batches
        for (const item of realizations) {
          await client.query(
            `INSERT INTO tax_realizations (
               user_id, investment_account_id, instrument_id, sell_transaction_id, buy_transaction_id,
               lot_index, matched_quantity, acquisition_date, disposal_date, acquisition_price,
               acquisition_expenses, acquisition_cost, disposal_price, cost_basis, sale_proceeds,
               transfer_expenses, applicable_fees, deductible_expenses, non_deductible_stt, realized_gain,
               holding_period_days, classification, tax_asset_type, asset_class, tax_year, tax_rule_version,
               applicable_tax_rate, resolution_status, unresolved_reason, created_at, updated_at
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, NOW(), NOW())`,
            [
              item.userId,
              item.investmentAccountId,
              item.instrumentId,
              item.sellTransactionId,
              item.buyTransactionId,
              item.lotIndex,
              item.matchedQuantity.toFixed(8),
              item.acquisitionDate.toISOString(),
              item.disposalDate.toISOString(),
              item.acquisitionPrice.toFixed(2),
              item.acquisitionExpenses.toFixed(2),
              item.acquisitionCost.toFixed(2),
              item.disposalPrice.toFixed(2),
              item.costBasis.toFixed(2),
              item.saleProceeds.toFixed(2),
              item.transferExpenses.toFixed(2),
              item.applicableFees.toFixed(2),
              item.deductibleExpenses.toFixed(2),
              item.nonDeductibleStt.toFixed(2),
              item.realizedGain.toFixed(2),
              item.holdingPeriodDays,
              item.classification,
              item.taxAssetType,
              item.assetClass,
              item.taxYear,
              item.taxRuleVersion,
              item.applicableTaxRate,
              item.resolutionStatus,
              item.unresolvedReason,
            ]
          );
        }
      }

      return realizations;
    };

    if (externalClient) {
      return await runReplay(externalClient);
    }
    return await executeTransaction(runReplay);
  }

  /**
   * Returns remaining open FIFO lots for a user, optionally filtered by account or instrument.
   */
  static async getOpenFifoLots(
    userId: string,
    filters?: { investmentAccountId?: string; instrumentId?: string },
    externalClient?: any
  ): Promise<OpenFifoLot[]> {
    if (!userId) {
      throw new Error('TaxEngineService: userId is required.');
    }

    const run = async (client: any): Promise<OpenFifoLot[]> => {
      const { openLots } = await this.simulateFifoMatching(userId, client);
      return openLots.filter((lot) => {
        if (filters?.investmentAccountId && lot.investmentAccountId !== filters.investmentAccountId) {
          return false;
        }
        if (filters?.instrumentId && lot.instrumentId !== filters.instrumentId) {
          return false;
        }
        return true;
      });
    };

    if (externalClient) {
      return await run(externalClient);
    }
    const { getRawPgClient } = await import('../db/index.ts');
    const client = await getRawPgClient();
    return await run(client);
  }
}

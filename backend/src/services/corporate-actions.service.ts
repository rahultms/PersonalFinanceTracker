import { Decimal } from 'decimal.js';
import { executeTransaction, getRawPgClient } from '../db/index.ts';
import { ApiError } from '../middleware/error.middleware.ts';
import { TaxEngineService } from './tax-engine.service.ts';
import { InvestmentHoldingsService } from './investment-holdings.service.ts';
import { InvestmentTransactionsService } from './investment-transactions.service.ts';
import {
  CorporateActionType,
  CorporateActionStatus,
  CreateCorporateActionDto,
  CorporateActionModel,
  CorporateActionAdjustmentModel,
  CorporateActionValidationResult,
  AffectedHoldingPreview,
  ApplyCorporateActionResult,
} from '../types/corporate-actions.types.ts';

export class CorporateActionsService {
  /**
   * Validate parameters and generate a preview of the affected holdings and accounts.
   */
  static async previewCorporateAction(
    userId: string,
    data: CreateCorporateActionDto
  ): Promise<CorporateActionValidationResult> {
    const errors: string[] = [];

    // 1. Validate action type
    const allowedTypes: CorporateActionType[] = [
      'STOCK_SPLIT',
      'REVERSE_SPLIT',
      'BONUS',
      'RIGHTS_ISSUE',
      'MERGER',
      'DEMERGER',
      'SPIN_OFF',
    ];
    if (!allowedTypes.includes(data.actionType)) {
      errors.push(`Invalid action type: ${data.actionType}. Allowed: ${allowedTypes.join(', ')}`);
    }

    // Resolve source & target instruments
    const sourceInstrumentId = data.sourceInstrumentId || data.instrumentId;
    const targetInstrumentId = data.targetInstrumentId || data.newInstrumentId;

    if (!sourceInstrumentId) {
      errors.push('Source instrument ID is required.');
    }

    // 2. Validate ratio numbers
    let num = new Decimal(0);
    let den = new Decimal(0);
    try {
      num = new Decimal(data.ratioNumerator);
      den = new Decimal(data.ratioDenominator);
      if (num.lte(0) || den.lte(0)) {
        errors.push('Ratio numerator and denominator must be positive numbers greater than 0.');
      }
    } catch {
      errors.push('Invalid ratio numerator or denominator values.');
    }

    // 3. Validate effective date and record date
    const effDate = new Date(data.effectiveDate);
    if (isNaN(effDate.getTime())) {
      errors.push('Invalid effective date format.');
    }

    let recDate = effDate;
    if (data.recordDate) {
      const parsedRec = new Date(data.recordDate);
      if (isNaN(parsedRec.getTime())) {
        errors.push('Invalid record date format.');
      } else {
        recDate = parsedRec;
      }
    }

    // 4. Validate Rights Issue specific parameters
    let subPrice = new Decimal(0);
    if (data.actionType === 'RIGHTS_ISSUE') {
      const isExplicitZeroSub = (data.subscribedQuantity !== undefined && data.subscribedQuantity !== null && String(data.subscribedQuantity).trim() !== '' && new Decimal(data.subscribedQuantity).eq(0))
        || (data.accountSubscriptions && Object.keys(data.accountSubscriptions).length > 0 && Object.values(data.accountSubscriptions).every(v => new Decimal(v).eq(0)));

      if (data.subscriptionPrice === undefined || data.subscriptionPrice === null || String(data.subscriptionPrice).trim() === '') {
        if (!isExplicitZeroSub) {
          errors.push('Subscription price is required for Rights Issue.');
        }
      } else {
        try {
          subPrice = new Decimal(data.subscriptionPrice);
          if (subPrice.lt(0)) {
            errors.push('Subscription price cannot be negative.');
          } else if (subPrice.lte(0) && !isExplicitZeroSub) {
            errors.push('Subscription price must be greater than 0 for paid Rights subscription.');
          }
        } catch {
          errors.push('Invalid subscription price.');
        }
      }
    }

    // 4b. Validate Merger / Demerger / Spin-off parameters
    let allocPercent = new Decimal(100);
    const isMultiInstrument = ['MERGER', 'DEMERGER', 'SPIN_OFF'].includes(data.actionType);
    if (isMultiInstrument) {
      if (!targetInstrumentId) {
        errors.push(`Target instrument is required for ${data.actionType}.`);
      } else if (targetInstrumentId === sourceInstrumentId) {
        errors.push('Target instrument cannot be the same as source instrument.');
      }

      if (data.actionType === 'DEMERGER' || data.actionType === 'SPIN_OFF') {
        if (data.allocationPercent === undefined || data.allocationPercent === null || String(data.allocationPercent).trim() === '') {
          errors.push(`Allocation percent is required for ${data.actionType}.`);
        } else {
          try {
            allocPercent = new Decimal(data.allocationPercent);
            if (allocPercent.lte(0) || allocPercent.gt(100)) {
              errors.push('Allocation percent must be greater than 0 and less than or equal to 100.');
            }
          } catch {
            errors.push('Invalid allocation percent.');
          }
        }
      }

      const validFracModes = ['ROUND_DOWN', 'ROUND_NEAREST', 'CASH_IN_LIEU', 'REJECT'];
      const fracMode = data.fractionalHandling || 'ROUND_DOWN';
      if (!validFracModes.includes(fracMode)) {
        errors.push(`Invalid fractional handling mode: ${fracMode}. Allowed: ${validFracModes.join(', ')}`);
      }

      if (fracMode === 'CASH_IN_LIEU') {
        const cilPrice = data.cashInLieuPrice || data.subscriptionPrice;
        if (cilPrice === undefined || cilPrice === null || String(cilPrice).trim() === '') {
          errors.push('Cash-in-lieu price is required when fractional handling is CASH_IN_LIEU.');
        } else {
          try {
            const p = new Decimal(cilPrice);
            if (p.lte(0)) {
              errors.push('Cash-in-lieu price must be greater than 0.');
            }
          } catch {
            errors.push('Invalid cash-in-lieu price.');
          }
        }
        if (!data.sourceAccountId) {
          errors.push('Source cash account is required for CASH_IN_LIEU fractional payout.');
        }
      }
    }

    // 5. Validate source instrument exists and belongs to user
    const client = await getRawPgClient();
    const instRes = await client.query(
      `SELECT id, symbol, name, is_active 
       FROM investment_instruments 
       WHERE id = $1 AND user_id = $2`,
      [sourceInstrumentId, userId]
    );

    if (instRes.rows.length === 0) {
      errors.push(isMultiInstrument ? 'Source instrument not found or access denied.' : 'Instrument not found or access denied.');
      return {
        isValid: false,
        errors,
        actionType: data.actionType,
        ratioNumerator: data.ratioNumerator ? data.ratioNumerator.toString() : '0',
        ratioDenominator: data.ratioDenominator ? data.ratioDenominator.toString() : '0',
        effectiveDate: isNaN(effDate.getTime()) ? '' : effDate.toISOString(),
        recordDate: data.recordDate ? (isNaN(recDate.getTime()) ? '' : recDate.toISOString()) : null,
        affectedHoldingsCount: 0,
        totalPreQuantity: '0',
        totalPostQuantity: '0',
        totalQuantityChange: '0',
        holdings: [],
      };
    }

    // 5b. Validate target instrument exists, belongs to user, and is active
    let targetInst: any = null;
    if (isMultiInstrument && targetInstrumentId) {
      const targetRes = await client.query(
        `SELECT id, symbol, name, is_active 
         FROM investment_instruments 
         WHERE id = $1 AND user_id = $2`,
        [targetInstrumentId, userId]
      );
      if (targetRes.rows.length === 0) {
        errors.push('Target instrument not found or access denied.');
      } else {
        targetInst = targetRes.rows[0];
        if (!targetInst.is_active) {
          errors.push('Target instrument is archived/inactive and cannot be used for corporate actions.');
        }
      }
    }

    // 6. Validate source bank/cash account if provided (ownership and active status)
    let srcAccount: any = null;
    if (data.sourceAccountId) {
      const srcCheck = await client.query(
        `SELECT id, name, current_balance::text as "currentBalance", is_active as "isActive"
         FROM accounts
         WHERE id = $1 AND user_id = $2`,
        [data.sourceAccountId, userId]
      );
      if (srcCheck.rows.length === 0) {
        errors.push('Source bank/cash account not found or access denied.');
      } else {
        srcAccount = srcCheck.rows[0];
        if (!srcAccount.isActive) {
          errors.push('Source bank/cash account is archived/inactive and cannot be used for corporate actions.');
        }
      }
    }

    // 7. Query user accounts/holdings for source instrument
    const accsRes = await client.query(
      `SELECT DISTINCT a.id as "investmentAccountId", a.name as "accountName",
              h.id as "holdingId", h.quantity::text as "currentQuantity", 
              h.average_cost::text as "currentAverageCost", h.invested_amount::text as "currentInvestedAmount"
       FROM investment_accounts a
       LEFT JOIN investment_holdings h ON h.investment_account_id = a.id AND h.instrument_id = $2
       WHERE a.user_id = $1 AND (
         h.id IS NOT NULL OR EXISTS (
           SELECT 1 FROM investment_transactions tx 
           WHERE tx.investment_account_id = a.id AND tx.instrument_id = $2 AND tx.user_id = $1
         )
       )`,
      [userId, sourceInstrumentId]
    );

    let multiplier = new Decimal(1);
    if (errors.length === 0 && num.gt(0) && den.gt(0)) {
      if (data.actionType === 'STOCK_SPLIT' || data.actionType === 'REVERSE_SPLIT') {
        multiplier = num.dividedBy(den);
      } else if (data.actionType === 'BONUS') {
        multiplier = num.dividedBy(den);
      }
    }

    let totalPre = new Decimal(0);
    let totalPost = new Decimal(0);
    let totalEntitlement = new Decimal(0);
    let totalSubscribed = new Decimal(0);
    let totalSubCost = new Decimal(0);
    let totalTargetQty = new Decimal(0);
    let totalTargetEntitlement = new Decimal(0);
    let totalFractionalShares = new Decimal(0);
    let totalCashInLieu = new Decimal(0);
    const previews: AffectedHoldingPreview[] = [];

    // For Rights Issue, eligibility is computed as of recordDate (if supplied) or effectiveDate
    const evaluationDate = data.actionType === 'RIGHTS_ISSUE' ? recDate : effDate;

    for (const row of accsRes.rows) {
      let preQty = new Decimal(0);
      let preAvgCost = new Decimal(0);
      let preInvested = new Decimal(0);

      // Replay transactions up to evaluationDate if evaluationDate is valid
      if (!isNaN(evaluationDate.getTime())) {
        const histTxsRes = await client.query(
          `SELECT id, transaction_type as "transactionType", transaction_date as "transactionDate",
                  quantity::text as "quantity", price::text as "price",
                  gross_amount::text as "grossAmount", net_amount::text as "netAmount",
                  metadata
           FROM investment_transactions
           WHERE user_id = $1 AND investment_account_id = $2 AND instrument_id = $3
             AND transaction_type IN ('BUY', 'SELL', 'BONUS', 'SPLIT', 'RIGHTS_ISSUE', 'RIGHTS_SUBSCRIPTION', 'MERGER', 'DEMERGER', 'SPIN_OFF')
             AND (
               DATE(transaction_date) < DATE($4)
               OR (DATE(transaction_date) = DATE($4) AND transaction_type IN ('BUY', 'RIGHTS_ISSUE', 'RIGHTS_SUBSCRIPTION'))
             )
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
          [userId, row.investmentAccountId, sourceInstrumentId, evaluationDate.toISOString()]
        );

        if (histTxsRes.rows.length > 0) {
          for (const tx of histTxsRes.rows) {
            const qty = new Decimal(tx.quantity || '0');
            const unitPrice = new Decimal(tx.price || '0');
            const net = new Decimal(tx.netAmount || '0');

            if (tx.transactionType === 'BUY' || tx.transactionType === 'RIGHTS_ISSUE' || tx.transactionType === 'RIGHTS_SUBSCRIPTION') {
              preQty = preQty.plus(qty);
              preInvested = preInvested.plus(net);
              preAvgCost = preQty.gt(0) ? preInvested.dividedBy(preQty) : unitPrice;
            } else if (tx.transactionType === 'BONUS') {
              preQty = preQty.plus(qty);
              preAvgCost = preQty.gt(0) ? preInvested.dividedBy(preQty) : new Decimal(0);
            } else if (tx.transactionType === 'SPLIT') {
              const m = InvestmentHoldingsService.resolveSplitMultiplier(tx.metadata, qty, preQty);
              if (m.gt(0) && !m.eq(1)) {
                preQty = preQty.times(m);
                preAvgCost = preQty.gt(0) ? preInvested.dividedBy(preQty) : new Decimal(0);
              }
            } else if (tx.transactionType === 'MERGER') {
              let m: any = {};
              try { m = typeof tx.metadata === 'string' ? JSON.parse(tx.metadata) : (tx.metadata || {}); } catch { m = {}; }
              if (m.direction === 'OUT') {
                if (qty.minus(preQty).gt(InvestmentHoldingsService.QUANTITY_EPSILON)) {
                  errors.push(
                    `Invalid historical ledger for account ${row.accountName || row.investmentAccountId}: MERGER surrender of ${qty.toString()} units exceeds available ${preQty.toString()} units.`
                  );
                  preQty = new Decimal(0);
                  break;
                }
                const rawNext = preQty.minus(qty);
                preQty = rawNext.lte(InvestmentHoldingsService.QUANTITY_EPSILON) ? new Decimal(0) : rawNext;
                preInvested = preQty.gt(0) ? preQty.times(preAvgCost) : new Decimal(0);
                if (preQty.eq(0)) preAvgCost = new Decimal(0);
              } else {
                preQty = preQty.plus(qty);
                preInvested = preInvested.plus(net);
                preAvgCost = preQty.gt(0) ? preInvested.dividedBy(preQty) : unitPrice;
              }
            } else if (tx.transactionType === 'DEMERGER' || tx.transactionType === 'SPIN_OFF') {
              let m: any = {};
              try { m = typeof tx.metadata === 'string' ? JSON.parse(tx.metadata) : (tx.metadata || {}); } catch { m = {}; }
              if (m.role === 'PARENT') {
                preInvested = InvestmentHoldingsService.computeDemergerParentBasis(m, preInvested, net);
                preAvgCost = preQty.gt(0) ? preInvested.dividedBy(preQty) : new Decimal(0);
              } else {
                preQty = preQty.plus(qty);
                preInvested = preInvested.plus(net);
                preAvgCost = preQty.gt(0) ? preInvested.dividedBy(preQty) : unitPrice;
              }
            } else if (tx.transactionType === 'SELL') {
              if (qty.minus(preQty).gt(InvestmentHoldingsService.QUANTITY_EPSILON)) {
                errors.push(
                  `Invalid historical ledger for account ${row.accountName || row.investmentAccountId}: SELL of ${qty.toString()} units exceeds available ${preQty.toString()} units.`
                );
                preQty = new Decimal(0);
                break;
              }
              const rawNext = preQty.minus(qty);
              preQty = rawNext.lte(InvestmentHoldingsService.QUANTITY_EPSILON) ? new Decimal(0) : rawNext;
              preInvested = preQty.gt(0) ? preQty.times(preAvgCost) : new Decimal(0);
              if (preQty.eq(0)) {
                preAvgCost = new Decimal(0);
              }
            }
          }
        } else if (row.currentQuantity && new Decimal(row.currentQuantity).gt(0)) {
          preQty = new Decimal(row.currentQuantity);
          preInvested = new Decimal(row.currentInvestedAmount || '0');
          preAvgCost = new Decimal(row.currentAverageCost || '0');
        }
      } else if (row.currentQuantity && new Decimal(row.currentQuantity).gt(0)) {
        preQty = new Decimal(row.currentQuantity);
        preInvested = new Decimal(row.currentInvestedAmount || '0');
        preAvgCost = new Decimal(row.currentAverageCost || '0');
      }

      if (preQty.lte(0)) {
        continue;
      }

      let postQty = preQty;
      let qtyChange = new Decimal(0);
      let postAvgCost = preAvgCost;
      let postInvested = preInvested;
      let entitlement: Decimal | undefined;
      let subscribedQty: Decimal | undefined;
      let subscriptionCost: Decimal | undefined;

      let targetEntitlement: Decimal | undefined;
      let targetQty: Decimal | undefined;
      let fracShares: Decimal | undefined;
      let cilAmount: Decimal | undefined;
      let parentBasis: Decimal | undefined;
      let targetBasis: Decimal | undefined;

      if (data.actionType === 'STOCK_SPLIT' || data.actionType === 'REVERSE_SPLIT') {
        postQty = preQty.times(multiplier);
        qtyChange = postQty.minus(preQty);
        postAvgCost = postQty.gt(0) ? preInvested.dividedBy(postQty) : new Decimal(0);
      } else if (data.actionType === 'BONUS') {
        const bonusShares = preQty.times(multiplier);
        postQty = preQty.plus(bonusShares);
        qtyChange = bonusShares;
        postAvgCost = postQty.gt(0) ? preInvested.dividedBy(postQty) : new Decimal(0);
      } else if (data.actionType === 'RIGHTS_ISSUE') {
        entitlement = preQty.times(num).dividedBy(den);

        if (data.accountSubscriptions && data.accountSubscriptions[row.investmentAccountId] !== undefined) {
          try {
            subscribedQty = new Decimal(data.accountSubscriptions[row.investmentAccountId]);
          } catch {
            errors.push(`Invalid subscribed quantity for account ${row.accountName}`);
            subscribedQty = entitlement;
          }
        } else if (data.subscribedQuantity !== undefined && data.subscribedQuantity !== null && String(data.subscribedQuantity).trim() !== '') {
          try {
            subscribedQty = new Decimal(data.subscribedQuantity);
          } catch {
            errors.push('Invalid subscribed quantity.');
            subscribedQty = entitlement;
          }
        } else {
          subscribedQty = entitlement;
        }

        if (subscribedQty.lt(0)) {
          errors.push(`Subscribed quantity cannot be negative for account ${row.accountName}.`);
        } else if (subscribedQty.gt(entitlement)) {
          errors.push(`Subscribed quantity (${subscribedQty.toString()}) exceeds entitlement (${entitlement.toString()}) for account ${row.accountName}.`);
        }

        subscriptionCost = subscribedQty.times(subPrice);
        postQty = preQty.plus(subscribedQty);
        qtyChange = subscribedQty;
        postInvested = preInvested.plus(subscriptionCost);
        postAvgCost = postQty.gt(0) ? postInvested.dividedBy(postQty) : new Decimal(0);

        totalEntitlement = totalEntitlement.plus(entitlement);
        totalSubscribed = totalSubscribed.plus(subscribedQty);
        totalSubCost = totalSubCost.plus(subscriptionCost);
      } else if (data.actionType === 'MERGER') {
        // MERGER: Source shares are extinguished (postQty = 0, postAvgCost = 0)
        // Target shares are created in the exchange ratio
        targetEntitlement = preQty.times(num).dividedBy(den);
        const floorShares = targetEntitlement.floor();
        fracShares = targetEntitlement.minus(floorShares);
        const fracMode = data.fractionalHandling || 'ROUND_DOWN';

        if (fracMode === 'REJECT') {
          if (fracShares.gt(0)) {
            errors.push(`Fractional share entitlement (${targetEntitlement.toString()}) encountered for account ${row.accountName} with REJECT fractional handling.`);
          }
          targetQty = targetEntitlement;
        } else if (fracMode === 'ROUND_DOWN') {
          targetQty = floorShares;
        } else if (fracMode === 'ROUND_NEAREST') {
          targetQty = targetEntitlement.round();
        } else if (fracMode === 'CASH_IN_LIEU') {
          targetQty = floorShares;
          const cilPrice = new Decimal(data.cashInLieuPrice || data.subscriptionPrice || 0);
          if (fracShares.gt(0)) {
            cilAmount = fracShares.times(cilPrice).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
          } else {
            cilAmount = new Decimal(0);
          }
        }

        // Cost basis conservation: targetBasis = preInvested - cilAmount
        targetBasis = Decimal.max(0, preInvested.minus(cilAmount || 0));
        parentBasis = new Decimal(0);
        postQty = new Decimal(0);
        qtyChange = preQty.negated();
        postAvgCost = new Decimal(0);
        postInvested = new Decimal(0);

        totalTargetEntitlement = totalTargetEntitlement.plus(targetEntitlement);
        totalTargetQty = totalTargetQty.plus(targetQty || 0);
        totalFractionalShares = totalFractionalShares.plus(fracShares);
        totalCashInLieu = totalCashInLieu.plus(cilAmount || 0);
      } else if (data.actionType === 'DEMERGER' || data.actionType === 'SPIN_OFF') {
        // DEMERGER / SPIN_OFF: Parent shares are retained (postQty = preQty)
        // Cost basis is apportioned: targetBasis = preInvested * (allocPercent / 100), parentBasis = preInvested - targetBasis
        targetEntitlement = preQty.times(num).dividedBy(den);
        const floorShares = targetEntitlement.floor();
        fracShares = targetEntitlement.minus(floorShares);
        const fracMode = data.fractionalHandling || 'ROUND_DOWN';

        if (fracMode === 'REJECT') {
          if (fracShares.gt(0)) {
            errors.push(`Fractional share entitlement (${targetEntitlement.toString()}) encountered for account ${row.accountName} with REJECT fractional handling.`);
          }
          targetQty = targetEntitlement;
        } else if (fracMode === 'ROUND_DOWN') {
          targetQty = floorShares;
        } else if (fracMode === 'ROUND_NEAREST') {
          targetQty = targetEntitlement.round();
        } else if (fracMode === 'CASH_IN_LIEU') {
          targetQty = floorShares;
          const cilPrice = new Decimal(data.cashInLieuPrice || data.subscriptionPrice || 0);
          if (fracShares.gt(0)) {
            cilAmount = fracShares.times(cilPrice).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
          } else {
            cilAmount = new Decimal(0);
          }
        }

        targetBasis = preInvested.times(allocPercent).dividedBy(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        parentBasis = preInvested.minus(targetBasis); // Exactly conserved!
        postQty = preQty;
        qtyChange = new Decimal(0);
        postInvested = parentBasis;
        postAvgCost = postQty.gt(0) ? postInvested.dividedBy(postQty) : new Decimal(0);

        totalTargetEntitlement = totalTargetEntitlement.plus(targetEntitlement);
        totalTargetQty = totalTargetQty.plus(targetQty || 0);
        totalFractionalShares = totalFractionalShares.plus(fracShares);
        totalCashInLieu = totalCashInLieu.plus(cilAmount || 0);
      }

      totalPre = totalPre.plus(preQty);
      totalPost = totalPost.plus(postQty);

      previews.push({
        holdingId: row.holdingId || '',
        investmentAccountId: row.investmentAccountId,
        investmentAccountName: row.accountName,
        preQuantity: preQty.toFixed(8),
        postQuantity: postQty.toFixed(8),
        quantityChange: qtyChange.toFixed(8),
        preAverageCost: preAvgCost.toFixed(2),
        postAverageCost: postAvgCost.toFixed(2),
        preInvestedAmount: preInvested.toFixed(2),
        postInvestedAmount: postInvested.toFixed(2),
        ...(data.actionType === 'RIGHTS_ISSUE' ? {
          eligibleQuantity: preQty.toFixed(8),
          entitlement: entitlement ? entitlement.toFixed(8) : '0',
          subscribedQuantity: subscribedQty ? subscribedQty.toFixed(8) : '0',
          subscriptionPrice: subPrice.toFixed(2),
          subscriptionCost: subscriptionCost ? subscriptionCost.toFixed(2) : '0.00',
          sourceAccountId: data.sourceAccountId || null,
          sourceAccountName: srcAccount ? srcAccount.name : null,
        } : {}),
        ...(isMultiInstrument ? {
          sourceInstrumentId,
          targetInstrumentId: targetInstrumentId || undefined,
          targetInstrumentSymbol: targetInst?.symbol,
          targetInstrumentName: targetInst?.name,
          targetEntitlement: targetEntitlement ? targetEntitlement.toFixed(8) : undefined,
          targetQuantity: targetQty ? targetQty.toFixed(8) : undefined,
          fractionalShares: fracShares ? fracShares.toFixed(8) : undefined,
          fractionalHandling: data.fractionalHandling || 'ROUND_DOWN',
          cashInLieuAmount: cilAmount ? cilAmount.toFixed(2) : undefined,
          parentAllocatedBasis: parentBasis ? parentBasis.toFixed(2) : undefined,
          targetAllocatedBasis: targetBasis ? targetBasis.toFixed(2) : undefined,
          allocationPercent: allocPercent ? allocPercent.toString() : undefined,
        } : {}),
      });
    }

    // Check sufficient funds if source account provided and subscription cost > 0
    if (data.actionType === 'RIGHTS_ISSUE' && srcAccount && totalSubCost.gt(0)) {
      const curBal = new Decimal(srcAccount.currentBalance || '0');
      if (curBal.lt(totalSubCost)) {
        errors.push(
          `Insufficient balance in source account. Available: ${curBal.toFixed(2)}, Required: ${totalSubCost.toFixed(2)}`
        );
      }
    }

    return {
      isValid: errors.length === 0,
      errors,
      actionType: data.actionType,
      ratioNumerator: num.toString(),
      ratioDenominator: den.toString(),
      effectiveDate: isNaN(effDate.getTime()) ? '' : effDate.toISOString(),
      recordDate: data.recordDate ? (isNaN(recDate.getTime()) ? '' : recDate.toISOString()) : null,
      affectedHoldingsCount: previews.length,
      totalPreQuantity: totalPre.toFixed(8),
      totalPostQuantity: totalPost.toFixed(8),
      totalQuantityChange: totalPost.minus(totalPre).toFixed(8),
      ...(data.actionType === 'RIGHTS_ISSUE' ? {
        totalEntitlement: totalEntitlement.toFixed(8),
        totalSubscribedQuantity: totalSubscribed.toFixed(8),
        subscriptionPrice: subPrice.toFixed(2),
        totalSubscriptionCost: totalSubCost.toFixed(2),
        sourceAccountId: data.sourceAccountId || null,
        sourceAccountName: srcAccount ? srcAccount.name : null,
      } : {}),
      ...(isMultiInstrument ? {
        sourceInstrumentId,
        sourceInstrumentSymbol: instRes.rows[0]?.symbol,
        targetInstrumentId: targetInstrumentId || undefined,
        targetInstrumentSymbol: targetInst?.symbol,
        targetInstrumentName: targetInst?.name,
        totalTargetQuantity: totalTargetQty.toFixed(8),
        totalTargetEntitlement: totalTargetEntitlement.toFixed(8),
        totalFractionalShares: totalFractionalShares.toFixed(8),
        totalCashInLieuAmount: totalCashInLieu.toFixed(2),
        allocationMethod: data.allocationMethod || 'PERCENTAGE',
        allocationPercent: allocPercent.toString(),
        fractionalHandling: data.fractionalHandling || 'ROUND_DOWN',
      } : {}),
      holdings: previews,
    };
  }

  /**
   * Create a corporate action entry. Validates data and stores in 'DRAFT' status.
   */
  static async createCorporateAction(
    userId: string,
    data: CreateCorporateActionDto
  ): Promise<CorporateActionModel> {
    const preview = await this.previewCorporateAction(userId, data);
    if (!preview.isValid) {
      const archivedError = preview.errors.find((e) => e.includes('archived/inactive'));
      if (archivedError) {
        throw new ApiError(409, archivedError, { code: 'ARCHIVED_ENTITY_CONFLICT', expose: true });
      }
      throw new Error(`Corporate action validation failed: ${preview.errors.join(', ')}`);
    }

    // Mandatory Rule: For paid Rights subscriptions (totalSubscribed > 0), sourceAccountId is mandatory!
    if (data.actionType === 'RIGHTS_ISSUE') {
      const totalSubQty = preview.totalSubscribedQuantity ? new Decimal(preview.totalSubscribedQuantity) : new Decimal(0);
      if (totalSubQty.gt(0)) {
        if (!data.sourceAccountId && (!data.accountSourceAccounts || Object.keys(data.accountSourceAccounts).length === 0)) {
          throw new Error('Corporate action validation failed: Source account is required for paid Rights Issue subscription.');
        }
      }
    }

    const client = await getRawPgClient();
    const sourceInstrumentId = data.sourceInstrumentId || data.instrumentId;
    const targetInstrumentId = data.targetInstrumentId || data.newInstrumentId || null;
    const isMulti = ['MERGER', 'DEMERGER', 'SPIN_OFF'].includes(data.actionType);

    const metaObj: Record<string, any> = data.metadata
      ? typeof data.metadata === 'string'
        ? JSON.parse(data.metadata)
        : { ...data.metadata }
      : {};

    if (data.actionType === 'RIGHTS_ISSUE') {
      if (data.subscribedQuantity !== undefined && data.subscribedQuantity !== null) {
        metaObj.subscribedQuantity = String(data.subscribedQuantity);
      }
      if (data.accountSubscriptions) {
        metaObj.accountSubscriptions = data.accountSubscriptions;
      }
      if (data.sourceAccountId) {
        metaObj.sourceAccountId = data.sourceAccountId;
      }
    } else if (isMulti) {
      if (sourceInstrumentId) metaObj.sourceInstrumentId = sourceInstrumentId;
      if (targetInstrumentId) metaObj.targetInstrumentId = targetInstrumentId;
      if (data.allocationMethod) metaObj.allocationMethod = data.allocationMethod;
      if (data.allocationPercent !== undefined && data.allocationPercent !== null) {
        metaObj.allocationPercent = String(data.allocationPercent);
      }
      if (data.fractionalHandling) metaObj.fractionalHandling = data.fractionalHandling;
      if (data.cashInLieuPrice !== undefined && data.cashInLieuPrice !== null) {
        metaObj.cashInLieuPrice = String(data.cashInLieuPrice);
      }
      if (data.sourceAccountId) metaObj.sourceAccountId = data.sourceAccountId;
    }

    const metaStr = Object.keys(metaObj).length > 0 ? JSON.stringify(metaObj) : null;
    const subPriceStr = (data.actionType === 'RIGHTS_ISSUE' && data.subscriptionPrice !== undefined && data.subscriptionPrice !== null)
      ? new Decimal(data.subscriptionPrice).toFixed(2)
      : null;

    const allocPercentStr = (isMulti && data.allocationPercent !== undefined && data.allocationPercent !== null)
      ? new Decimal(data.allocationPercent).toFixed(4)
      : null;

    const cilPriceStr = (isMulti && data.cashInLieuPrice !== undefined && data.cashInLieuPrice !== null)
      ? new Decimal(data.cashInLieuPrice).toFixed(2)
      : null;

    const res = await client.query(
      `INSERT INTO corporate_actions (
         id, user_id, instrument_id, source_instrument_id, target_instrument_id,
         action_type, effective_date, record_date,
         ratio_numerator, ratio_denominator, subscription_price, new_instrument_id,
         allocation_method, allocation_percent, fractional_handling, cash_in_lieu_price,
         status, notes, metadata, created_at, updated_at
       )
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'DRAFT', $16, $17, NOW(), NOW())
       RETURNING id, user_id as "userId", instrument_id as "instrumentId",
                 source_instrument_id as "sourceInstrumentId",
                 target_instrument_id as "targetInstrumentId",
                 action_type as "actionType", effective_date as "effectiveDate",
                 record_date as "recordDate", ratio_numerator::text as "ratioNumerator",
                 ratio_denominator::text as "ratioDenominator",
                 subscription_price::text as "subscriptionPrice",
                 new_instrument_id as "newInstrumentId",
                 allocation_method as "allocationMethod",
                 allocation_percent::text as "allocationPercent",
                 fractional_handling as "fractionalHandling",
                 cash_in_lieu_price::text as "cashInLieuPrice",
                 status, notes, metadata,
                 applied_at as "appliedAt", error_message as "errorMessage",
                 created_at as "createdAt", updated_at as "updatedAt"`,
      [
        userId,
        sourceInstrumentId,
        sourceInstrumentId,
        targetInstrumentId,
        data.actionType,
        new Date(data.effectiveDate).toISOString(),
        data.recordDate ? new Date(data.recordDate).toISOString() : null,
        new Decimal(data.ratioNumerator).toFixed(8),
        new Decimal(data.ratioDenominator).toFixed(8),
        subPriceStr,
        targetInstrumentId,
        data.allocationMethod || (isMulti ? 'PERCENTAGE' : null),
        allocPercentStr,
        data.fractionalHandling || (isMulti ? 'ROUND_DOWN' : null),
        cilPriceStr,
        data.notes || null,
        metaStr,
      ]
    );

    return res.rows[0];
  }

  /**
   * Apply a Corporate Action atomically and idempotently.
   * Updates holdings, generates ledger transactions, records adjustments audit trail,
   * creates first-class cash movements for Rights Issue subscriptions, and triggers TaxEngineService FIFO replay.
   */
  static async applyCorporateAction(
    userId: string,
    corporateActionId: string,
    options?: { sourceAccountId?: string } | string
  ): Promise<ApplyCorporateActionResult> {
    return await executeTransaction(async (txClient) => {
      // 1. Lock and load the corporate action record FOR UPDATE
      const actionRes = await txClient.query(
        `SELECT id, user_id as "userId", instrument_id as "instrumentId",
                source_instrument_id as "sourceInstrumentId",
                target_instrument_id as "targetInstrumentId",
                action_type as "actionType", effective_date as "effectiveDate",
                record_date as "recordDate", ratio_numerator::text as "ratioNumerator",
                ratio_denominator::text as "ratioDenominator",
                subscription_price::text as "subscriptionPrice",
                new_instrument_id as "newInstrumentId",
                allocation_method as "allocationMethod",
                allocation_percent::text as "allocationPercent",
                fractional_handling as "fractionalHandling",
                cash_in_lieu_price::text as "cashInLieuPrice",
                status, notes, metadata,
                applied_at as "appliedAt", error_message as "errorMessage",
                created_at as "createdAt", updated_at as "updatedAt"
         FROM corporate_actions
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [corporateActionId, userId]
      );

      if (actionRes.rows.length === 0) {
        throw new Error('Corporate action not found or unauthorized.');
      }

      const action: CorporateActionModel = actionRes.rows[0];

      // 2. Idempotency Check: if already applied, return existing audit adjustments without duplicate mutations
      if (action.status === 'APPLIED') {
        const existingAdjustmentsRes = await txClient.query(
          `SELECT id, corporate_action_id as "corporateActionId", user_id as "userId",
                  investment_account_id as "investmentAccountId", instrument_id as "instrumentId",
                  holding_id as "holdingId", investment_transaction_id as "investmentTransactionId",
                  action_type as "actionType", pre_quantity::text as "preQuantity",
                  post_quantity::text as "postQuantity", quantity_change::text as "quantityChange",
                  pre_average_cost::text as "preAverageCost", post_average_cost::text as "postAverageCost",
                  pre_invested_amount::text as "preInvestedAmount", post_invested_amount::text as "postInvestedAmount",
                  details, applied_at as "appliedAt"
           FROM corporate_action_adjustments
           WHERE corporate_action_id = $1 AND user_id = $2
           ORDER BY applied_at ASC`,
          [corporateActionId, userId]
        );

        const existingCashMovementsRes = await txClient.query(
          `SELECT cm.id, cm.direction, cm.amount::text as "amount", cm.movement_type as "movementType",
                  cm.account_id as "accountId", cm.transaction_date as "transactionDate", cm.notes
           FROM investment_cash_movements cm
           JOIN investment_transactions tx ON tx.id = cm.investment_transaction_id
           WHERE tx.corporate_action_id = $1 AND tx.user_id = $2
           ORDER BY cm.transaction_date ASC, cm.created_at ASC`,
          [corporateActionId, userId]
        );

        return {
          corporateAction: action,
          adjustments: existingAdjustmentsRes.rows,
          cashMovements: existingCashMovementsRes.rows,
          alreadyApplied: true,
        };
      }

      const num = new Decimal(action.ratioNumerator);
      const den = new Decimal(action.ratioDenominator);
      if (num.lte(0) || den.lte(0)) {
        throw new Error('Corporate action ratio numerator and denominator must be positive numbers.');
      }

      // Parse metadata for Rights Issue subscriptions or multi-instrument options
      let parsedActionMeta: any = {};
      if (action.metadata) {
        try {
          parsedActionMeta = typeof action.metadata === 'string' ? JSON.parse(action.metadata) : action.metadata;
        } catch {
          parsedActionMeta = {};
        }
      }

      const overrideSourceAccountId = typeof options === 'string' ? options : options?.sourceAccountId;
      const resolvedSourceAccountId = overrideSourceAccountId || parsedActionMeta.sourceAccountId || null;

      const sourceInstrumentId = action.sourceInstrumentId || action.instrumentId;
      const targetInstrumentId = action.targetInstrumentId || action.newInstrumentId || null;
      const isMulti = ['MERGER', 'DEMERGER', 'SPIN_OFF'].includes(action.actionType);

      let targetInstRow: any = null;
      let sourceInstRow: any = null;

      // Canonical lock order: (0) corporate_actions -> (2) investment_instruments ASC -> (3) accounts ASC -> (5) investment_holdings
      if (isMulti) {
        if (!targetInstrumentId) {
          throw new Error(`Target instrument is required for ${action.actionType}.`);
        }
        if (targetInstrumentId === sourceInstrumentId) {
          throw new Error('Target instrument cannot be the same as source instrument.');
        }

        // Lock both involved instruments in deterministic ascending UUID order
        const instrumentIdsToLock = [sourceInstrumentId, targetInstrumentId].sort();
        const lockedInstsRes = await txClient.query(
          `SELECT id, symbol, name, is_active as "isActive"
           FROM investment_instruments
           WHERE user_id = $1 AND id = ANY($2::uuid[])
           ORDER BY id ASC
           FOR UPDATE`,
          [userId, instrumentIdsToLock]
        );
        const instById = new Map<string, any>();
        for (const row of lockedInstsRes.rows) {
          instById.set(row.id, row);
        }

        targetInstRow = instById.get(targetInstrumentId);
        if (!targetInstRow) {
          throw new Error('Target instrument not found or access denied.');
        }
        if (!targetInstRow.isActive) {
          throw new ApiError(
            409,
            'Target instrument is archived/inactive and cannot be used for corporate actions.',
            { code: 'ARCHIVED_ENTITY_CONFLICT', expose: true }
          );
        }

        sourceInstRow = instById.get(sourceInstrumentId);
        if (!sourceInstRow) {
          throw new Error('Source instrument not found or access denied.');
        }
      } else {
        const srcInstRes = await txClient.query(
          `SELECT id, symbol, name, is_active as "isActive"
           FROM investment_instruments
           WHERE id = $1 AND user_id = $2
           FOR UPDATE`,
          [sourceInstrumentId, userId]
        );
        if (srcInstRes.rows.length === 0) {
          throw new Error('Source instrument not found or access denied.');
        }
        sourceInstRow = srcInstRes.rows[0];
      }

      // 3. Find all candidate accounts for this user and instrument in deterministic order
      const accsRes = await txClient.query(
        `SELECT DISTINCT a.id as "investmentAccountId"
         FROM investment_accounts a
         LEFT JOIN investment_holdings h ON h.investment_account_id = a.id AND h.instrument_id = $2
         WHERE a.user_id = $1 AND (
           h.id IS NOT NULL OR EXISTS (
             SELECT 1 FROM investment_transactions tx 
             WHERE tx.investment_account_id = a.id AND tx.instrument_id = $2 AND tx.user_id = $1
           )
         )
         ORDER BY a.id ASC`,
        [userId, sourceInstrumentId]
      );

      const multiplier = num.dividedBy(den);
      const insertedAdjustments: CorporateActionAdjustmentModel[] = [];
      const recordedCashMovements: any[] = [];

      // For Rights Issue, position evaluation is based on recordDate (if present) or effectiveDate
      const evaluationDate = (action.actionType === 'RIGHTS_ISSUE' && action.recordDate)
        ? new Date(action.recordDate)
        : new Date(action.effectiveDate);

      // Pre-validate total planned subscription quantity and cost for Rights Issue
      if (action.actionType === 'RIGHTS_ISSUE') {
        let totalRequiredSubQty = new Decimal(0);
        const subPrice = action.subscriptionPrice ? new Decimal(action.subscriptionPrice) : new Decimal(0);
        const requiredCostByCashAccountId = new Map<string, Decimal>();
        let missingFundingAccountForEligibleSub = false;

        for (const acc of accsRes.rows) {
          const histTxsRes = await txClient.query(
            `SELECT id, transaction_type as "transactionType", quantity::text as "quantity",
                    metadata
             FROM investment_transactions
             WHERE user_id = $1 AND investment_account_id = $2 AND instrument_id = $3
               AND transaction_type IN ('BUY', 'SELL', 'BONUS', 'SPLIT', 'RIGHTS_ISSUE', 'RIGHTS_SUBSCRIPTION', 'MERGER', 'DEMERGER', 'SPIN_OFF')
               AND (
                 DATE(transaction_date) < DATE($4)
                 OR (DATE(transaction_date) = DATE($4) AND transaction_type IN ('BUY', 'RIGHTS_ISSUE', 'RIGHTS_SUBSCRIPTION'))
               )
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
            [userId, acc.investmentAccountId, sourceInstrumentId, evaluationDate.toISOString()]
          );

          let preQty = new Decimal(0);
          if (histTxsRes.rows.length > 0) {
            for (const tx of histTxsRes.rows) {
              const q = new Decimal(tx.quantity || '0');
              if (tx.transactionType === 'BUY' || tx.transactionType === 'RIGHTS_ISSUE' || tx.transactionType === 'RIGHTS_SUBSCRIPTION' || tx.transactionType === 'BONUS') {
                preQty = preQty.plus(q);
              } else if (tx.transactionType === 'SPLIT') {
                const m = InvestmentHoldingsService.resolveSplitMultiplier(tx.metadata, q, preQty);
                if (m.gt(0) && !m.eq(1)) {
                  preQty = preQty.times(m);
                }
              } else if (tx.transactionType === 'MERGER') {
                let m: any = {};
                try { m = typeof tx.metadata === 'string' ? JSON.parse(tx.metadata) : (tx.metadata || {}); } catch { m = {}; }
                if (m.direction === 'OUT') {
                  if (q.minus(preQty).gt(InvestmentHoldingsService.QUANTITY_EPSILON)) {
                    throw new Error(
                      `Invalid holding history for account ${acc.investmentAccountId}: MERGER surrender of ${q.toString()} units exceeds available ${preQty.toString()} units.`
                    );
                  }
                  const rawNext = preQty.minus(q);
                  preQty = rawNext.lte(InvestmentHoldingsService.QUANTITY_EPSILON) ? new Decimal(0) : rawNext;
                } else {
                  preQty = preQty.plus(q);
                }
              } else if (tx.transactionType === 'DEMERGER' || tx.transactionType === 'SPIN_OFF') {
                let m: any = {};
                try { m = typeof tx.metadata === 'string' ? JSON.parse(tx.metadata) : (tx.metadata || {}); } catch { m = {}; }
                if (m.role !== 'PARENT') {
                  preQty = preQty.plus(q);
                }
              } else if (tx.transactionType === 'SELL') {
                if (q.minus(preQty).gt(InvestmentHoldingsService.QUANTITY_EPSILON)) {
                  throw new Error(
                    `Invalid holding history for account ${acc.investmentAccountId}: SELL of ${q.toString()} units exceeds available ${preQty.toString()} units.`
                  );
                }
                const rawNext = preQty.minus(q);
                preQty = rawNext.lte(InvestmentHoldingsService.QUANTITY_EPSILON) ? new Decimal(0) : rawNext;
              }
            }
          } else {
            // Unlocked fallback check matching main execution replay for manual holdings without transaction history
            const manualHoldRes = await txClient.query(
              `SELECT quantity::text as "quantity"
               FROM investment_holdings
               WHERE user_id = $1 AND investment_account_id = $2 AND instrument_id = $3`,
              [userId, acc.investmentAccountId, sourceInstrumentId]
            );
            if (manualHoldRes.rows.length > 0) {
              const manualQty = new Decimal(manualHoldRes.rows[0].quantity || '0');
              if (manualQty.gt(0)) {
                preQty = manualQty;
              }
            }
          }

          if (preQty.gt(0)) {
            const entitlement = preQty.times(num).dividedBy(den);
            let subQty = entitlement;
            if (parsedActionMeta.accountSubscriptions && parsedActionMeta.accountSubscriptions[acc.investmentAccountId] !== undefined) {
              subQty = new Decimal(parsedActionMeta.accountSubscriptions[acc.investmentAccountId]);
            } else if (parsedActionMeta.subscribedQuantity !== undefined && parsedActionMeta.subscribedQuantity !== null && String(parsedActionMeta.subscribedQuantity).trim() !== '') {
              subQty = new Decimal(parsedActionMeta.subscribedQuantity);
            }
            if (subQty.gt(entitlement)) {
              throw new Error(`Subscribed quantity (${subQty.toString()}) exceeds entitlement (${entitlement.toString()}) for account ${acc.investmentAccountId}`);
            }
            if (subQty.lt(0)) {
              throw new Error(`Subscribed quantity cannot be negative for account ${acc.investmentAccountId}`);
            }
            if (subQty.gt(0)) {
              totalRequiredSubQty = totalRequiredSubQty.plus(subQty);
              const rawFundingId =
                parsedActionMeta.accountSourceAccounts?.[acc.investmentAccountId] ||
                resolvedSourceAccountId ||
                null;
              const accFundingId = typeof rawFundingId === 'string' ? rawFundingId.trim() : '';
              if (!accFundingId) {
                missingFundingAccountForEligibleSub = true;
              } else {
                const subCost = subQty.times(subPrice);
                const prevCost = requiredCostByCashAccountId.get(accFundingId) || new Decimal(0);
                requiredCostByCashAccountId.set(accFundingId, prevCost.plus(subCost));
              }
            }
          }
        }

        if (totalRequiredSubQty.gt(0)) {
          // 1. Subscription price must be strictly positive
          if (subPrice.lte(0)) {
            throw new Error('Subscription price must be greater than 0 for paid Rights subscription.');
          }

          // 2. Every eligible paid subscription must have a configured funding cash account
          if (missingFundingAccountForEligibleSub || requiredCostByCashAccountId.size === 0) {
            throw new Error('Source account is required for paid Rights Issue subscription.');
          }

          // 3. Lock only the funding cash accounts that will be debited in ascending UUID order (Level 3) & verify active
          const sortedCashIds = Array.from(requiredCostByCashAccountId.keys()).sort();
          const lockedCashRes = await txClient.query(
            `SELECT id, name, current_balance::text as "currentBalance", is_active as "isActive"
             FROM accounts
             WHERE user_id = $1 AND id = ANY($2::uuid[])
             ORDER BY id ASC
             FOR UPDATE`,
            [userId, sortedCashIds]
          );
          const cashById = new Map<string, any>();
          for (const row of lockedCashRes.rows) {
            cashById.set(row.id, row);
          }

          for (const cid of sortedCashIds) {
            const accRow = cashById.get(cid);
            if (!accRow) {
              throw new Error('Source bank/cash account not found or access denied');
            }
            if (!accRow.isActive) {
              throw new ApiError(
                409,
                'Source bank/cash account is archived/inactive and cannot be used for cash movements.',
                { code: 'ARCHIVED_ENTITY_CONFLICT', expose: true }
              );
            }
            const availBal = new Decimal(accRow.currentBalance || '0');
            const reqCost = requiredCostByCashAccountId.get(cid) || new Decimal(0);
            if (availBal.lt(reqCost)) {
              throw new Error(
                `Insufficient balance in source account. Available: ${availBal.toFixed(2)}, Required: ${reqCost.toFixed(2)}`
              );
            }
          }
        }
      }

      // Pre-validation for Multi-Instrument Actions (Fractional REJECT & CASH_IN_LIEU)
      const fracMode = action.fractionalHandling || parsedActionMeta.fractionalHandling || 'ROUND_DOWN';
      if (isMulti && fracMode === 'CASH_IN_LIEU') {
        const cilAccountId = resolvedSourceAccountId || parsedActionMeta.sourceAccountId;
        if (!cilAccountId) {
          throw new Error('Source cash account is required for CASH_IN_LIEU fractional payout.');
        }
        const cilCheck = await txClient.query(
          `SELECT id, name, is_active as "isActive"
           FROM accounts
           WHERE id = $1 AND user_id = $2
           FOR UPDATE`,
          [cilAccountId, userId]
        );
        if (cilCheck.rows.length === 0) {
          throw new Error('Source bank/cash account not found or access denied');
        }
        if (!cilCheck.rows[0].isActive) {
          throw new ApiError(
            409,
            'Source bank/cash account is archived/inactive and cannot be used for cash movements.',
            { code: 'ARCHIVED_ENTITY_CONFLICT', expose: true }
          );
        }
      }

      // 4. Process each account: determine position at evaluationDate, record transaction and adjustment, then rebuild holding
      for (const acc of accsRes.rows) {
        // For multi-instrument actions, pre-lock involved holdings in deterministic ascending instrument_id order (Level 5)
        let preLockedTargetHolding: any = null;
        let holding: any = null;
        if (isMulti && targetInstrumentId) {
          const orderedInstIds = [sourceInstrumentId, targetInstrumentId].sort();
          for (const instId of orderedInstIds) {
            const h = await InvestmentHoldingsService.getOrCreateHolding(
              userId,
              acc.investmentAccountId,
              instId,
              'INR',
              txClient
            );
            if (instId === sourceInstrumentId) {
              holding = h;
            } else {
              preLockedTargetHolding = h;
            }
          }
        } else {
          holding = await InvestmentHoldingsService.getOrCreateHolding(
            userId,
            acc.investmentAccountId,
            sourceInstrumentId,
            'INR',
            txClient
          );
        }

        // Compute holding position as of evaluationDate from transaction ledger
        const histTxsRes = await txClient.query(
          `SELECT id, transaction_type as "transactionType", transaction_date as "transactionDate",
                  quantity::text as "quantity", price::text as "price",
                  gross_amount::text as "grossAmount", net_amount::text as "netAmount",
                  metadata
           FROM investment_transactions
           WHERE user_id = $1 AND investment_account_id = $2 AND instrument_id = $3
             AND transaction_type IN ('BUY', 'SELL', 'BONUS', 'SPLIT', 'RIGHTS_ISSUE', 'RIGHTS_SUBSCRIPTION', 'MERGER', 'DEMERGER', 'SPIN_OFF')
             AND (
               DATE(transaction_date) < DATE($4)
               OR (DATE(transaction_date) = DATE($4) AND transaction_type IN ('BUY', 'RIGHTS_ISSUE', 'RIGHTS_SUBSCRIPTION'))
             )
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
          [userId, acc.investmentAccountId, sourceInstrumentId, evaluationDate.toISOString()]
        );

        let preQty = new Decimal(0);
        let preInvested = new Decimal(0);
        let preAvgCost = new Decimal(0);

        if (histTxsRes.rows.length > 0) {
          for (const tx of histTxsRes.rows) {
            const qty = new Decimal(tx.quantity || '0');
            const unitPrice = new Decimal(tx.price || '0');
            const net = new Decimal(tx.netAmount || '0');

            if (tx.transactionType === 'BUY' || tx.transactionType === 'RIGHTS_ISSUE' || tx.transactionType === 'RIGHTS_SUBSCRIPTION') {
              preQty = preQty.plus(qty);
              preInvested = preInvested.plus(net);
              preAvgCost = preQty.gt(0) ? preInvested.dividedBy(preQty) : unitPrice;
            } else if (tx.transactionType === 'BONUS') {
              preQty = preQty.plus(qty);
              preAvgCost = preQty.gt(0) ? preInvested.dividedBy(preQty) : new Decimal(0);
            } else if (tx.transactionType === 'SPLIT') {
              const m = InvestmentHoldingsService.resolveSplitMultiplier(tx.metadata, qty, preQty);
              if (m.gt(0) && !m.eq(1)) {
                preQty = preQty.times(m);
                preAvgCost = preQty.gt(0) ? preInvested.dividedBy(preQty) : new Decimal(0);
              }
            } else if (tx.transactionType === 'MERGER') {
              let m: any = {};
              try { m = typeof tx.metadata === 'string' ? JSON.parse(tx.metadata) : (tx.metadata || {}); } catch { m = {}; }
              if (m.direction === 'OUT') {
                if (qty.minus(preQty).gt(InvestmentHoldingsService.QUANTITY_EPSILON)) {
                  throw new Error(
                    `Invalid holding history for account ${acc.investmentAccountId}: MERGER surrender of ${qty.toString()} units exceeds available ${preQty.toString()} units.`
                  );
                }
                const rawNext = preQty.minus(qty);
                preQty = rawNext.lte(InvestmentHoldingsService.QUANTITY_EPSILON) ? new Decimal(0) : rawNext;
                preInvested = preQty.gt(0) ? preQty.times(preAvgCost) : new Decimal(0);
                if (preQty.eq(0)) preAvgCost = new Decimal(0);
              } else {
                preQty = preQty.plus(qty);
                preInvested = preInvested.plus(net);
                preAvgCost = preQty.gt(0) ? preInvested.dividedBy(preQty) : unitPrice;
              }
            } else if (tx.transactionType === 'DEMERGER' || tx.transactionType === 'SPIN_OFF') {
              let m: any = {};
              try { m = typeof tx.metadata === 'string' ? JSON.parse(tx.metadata) : (tx.metadata || {}); } catch { m = {}; }
              if (m.role === 'PARENT') {
                preInvested = InvestmentHoldingsService.computeDemergerParentBasis(m, preInvested, net);
                preAvgCost = preQty.gt(0) ? preInvested.dividedBy(preQty) : new Decimal(0);
              } else {
                preQty = preQty.plus(qty);
                preInvested = preInvested.plus(net);
                preAvgCost = preQty.gt(0) ? preInvested.dividedBy(preQty) : unitPrice;
              }
            } else if (tx.transactionType === 'SELL') {
              if (qty.minus(preQty).gt(InvestmentHoldingsService.QUANTITY_EPSILON)) {
                throw new Error(
                  `Invalid holding history for account ${acc.investmentAccountId}: SELL of ${qty.toString()} units exceeds available ${preQty.toString()} units.`
                );
              }
              const rawNext = preQty.minus(qty);
              preQty = rawNext.lte(InvestmentHoldingsService.QUANTITY_EPSILON) ? new Decimal(0) : rawNext;
              preInvested = preQty.gt(0) ? preQty.times(preAvgCost) : new Decimal(0);
              if (preQty.eq(0)) {
                preAvgCost = new Decimal(0);
              }
            }
          }
        } else if (holding && new Decimal(holding.quantity || '0').gt(0)) {
          // Fallback for manual holding without transaction history
          preQty = new Decimal(holding.quantity);
          preInvested = new Decimal(holding.investedAmount || '0');
          preAvgCost = new Decimal(holding.averageCost || '0');
        }

        // If no shares held at evaluation date, skip adjustments for this account
        if (preQty.lte(0)) {
          continue;
        }

        let postQty = preQty;
        let qtyChange = new Decimal(0);
        let postAvgCost = preAvgCost;
        let postInvested = preInvested;
        let txType = 'SPLIT';
        let txPrice = new Decimal(0);
        let txQty = new Decimal(0);
        let txGross = new Decimal(0);
        let txNet = new Decimal(0);
        let txNotes = '';
        let txMeta: Record<string, any> = {};

        if (action.actionType === 'STOCK_SPLIT' || action.actionType === 'REVERSE_SPLIT') {
          postQty = preQty.times(multiplier);
          qtyChange = postQty.minus(preQty);
          postAvgCost = postQty.gt(0) ? preInvested.dividedBy(postQty) : new Decimal(0);
          postInvested = preInvested;
          txType = 'SPLIT';
          txPrice = postAvgCost;
          txQty = postQty;
          txGross = new Decimal(0);
          txNet = new Decimal(0);
          txNotes = `${action.actionType === 'STOCK_SPLIT' ? 'Stock Split' : 'Reverse Stock Split'} ${num.toString()}:${den.toString()}`;
          txMeta = {
            corporateActionId: action.id,
            actionType: action.actionType,
            ratioNumerator: num.toString(),
            ratioDenominator: den.toString(),
            multiplier: multiplier.toString(),
            preQuantity: preQty.toFixed(8),
            postQuantity: postQty.toFixed(8),
          };
        } else if (action.actionType === 'BONUS') {
          const bonusShares = preQty.times(multiplier);
          postQty = preQty.plus(bonusShares);
          qtyChange = bonusShares;
          postAvgCost = postQty.gt(0) ? preInvested.dividedBy(postQty) : new Decimal(0);
          postInvested = preInvested;
          txType = 'BONUS';
          // Under Section 55(2)(aa), cost of acquisition of bonus shares is nil (0.00)
          txPrice = new Decimal(0);
          txQty = bonusShares;
          txGross = new Decimal(0);
          txNet = new Decimal(0);
          txNotes = `Bonus Shares ${num.toString()}:${den.toString()}`;
          txMeta = {
            corporateActionId: action.id,
            actionType: 'BONUS',
            ratioNumerator: num.toString(),
            ratioDenominator: den.toString(),
            bonusMultiplier: multiplier.toString(),
            preQuantity: preQty.toFixed(8),
            postQuantity: postQty.toFixed(8),
            bonusShares: bonusShares.toFixed(8),
          };
        } else if (action.actionType === 'RIGHTS_ISSUE') {
          const subPrice = action.subscriptionPrice ? new Decimal(action.subscriptionPrice) : new Decimal(0);
          const entitlement = preQty.times(num).dividedBy(den);

          let subscribedQty = entitlement;
          if (parsedActionMeta.accountSubscriptions && parsedActionMeta.accountSubscriptions[acc.investmentAccountId] !== undefined) {
            subscribedQty = new Decimal(parsedActionMeta.accountSubscriptions[acc.investmentAccountId]);
          } else if (parsedActionMeta.subscribedQuantity !== undefined && parsedActionMeta.subscribedQuantity !== null && String(parsedActionMeta.subscribedQuantity).trim() !== '') {
            subscribedQty = new Decimal(parsedActionMeta.subscribedQuantity);
          }

          if (subscribedQty.lt(0)) {
            throw new Error(`Subscribed quantity cannot be negative: ${subscribedQty.toString()}`);
          }
          if (subscribedQty.gt(entitlement)) {
            throw new Error(`Subscribed quantity (${subscribedQty.toString()}) exceeds entitlement (${entitlement.toString()}) for account ${acc.investmentAccountId}`);
          }

          const subscriptionCost = subscribedQty.times(subPrice);
          postQty = preQty.plus(subscribedQty);
          qtyChange = subscribedQty;
          postInvested = preInvested.plus(subscriptionCost);
          postAvgCost = postQty.gt(0) ? postInvested.dividedBy(postQty) : new Decimal(0);

          txType = 'RIGHTS_ISSUE';
          txPrice = subPrice;
          txQty = subscribedQty;
          txGross = subscriptionCost;
          txNet = subscriptionCost;
          txNotes = action.notes || `Rights Issue Subscription: ${subscribedQty.toString()} units @ ₹${subPrice.toFixed(2)}`;
          txMeta = {
            corporateActionId: action.id,
            actionType: 'RIGHTS_ISSUE',
            ratioNumerator: num.toString(),
            ratioDenominator: den.toString(),
            subscriptionPrice: subPrice.toFixed(2),
            eligibleQuantity: preQty.toFixed(8),
            entitlement: entitlement.toFixed(8),
            subscribedQuantity: subscribedQty.toFixed(8),
            subscriptionCost: subscriptionCost.toFixed(2),
            preQuantity: preQty.toFixed(8),
            postQuantity: postQty.toFixed(8),
          };
        } else if (action.actionType === 'MERGER') {
          const targetEntitlement = preQty.times(num).dividedBy(den);
          const floorShares = targetEntitlement.floor();
          const fracShares = targetEntitlement.minus(floorShares);
          const fracMode = action.fractionalHandling || parsedActionMeta.fractionalHandling || 'ROUND_DOWN';

          let targetQty = floorShares;
          let cilAmount = new Decimal(0);
          const cilPrice = new Decimal(action.cashInLieuPrice || parsedActionMeta.cashInLieuPrice || 0);

          if (fracMode === 'REJECT') {
            if (fracShares.gt(0)) {
              throw new Error(`Fractional share entitlement (${targetEntitlement.toString()}) encountered with REJECT fractional handling.`);
            }
            targetQty = targetEntitlement;
          } else if (fracMode === 'ROUND_DOWN') {
            targetQty = floorShares;
          } else if (fracMode === 'ROUND_NEAREST') {
            targetQty = targetEntitlement.round();
          } else if (fracMode === 'CASH_IN_LIEU') {
            targetQty = floorShares;
            if (fracShares.gt(0)) {
              cilAmount = fracShares.times(cilPrice).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
            }
          }

          // Transferred basis = original invested minus any cash-in-lieu payout
          const targetBasis = Decimal.max(0, preInvested.minus(cilAmount));

          postQty = new Decimal(0);
          qtyChange = preQty.negated();
          postAvgCost = new Decimal(0);
          postInvested = new Decimal(0);

          txType = 'MERGER';
          txPrice = preAvgCost;
          txQty = preQty;
          txGross = preInvested;
          txNet = preInvested;
          txNotes = action.notes || `Merger: ${preQty.toString()} shares exchanged for ${targetQty.toString()} ${targetInstRow?.symbol || ''}`;
          txMeta = {
            direction: 'OUT',
            role: 'SOURCE',
            corporateActionId: action.id,
            actionType: 'MERGER',
            sourceInstrumentId,
            targetInstrumentId,
            ratioNumerator: num.toString(),
            ratioDenominator: den.toString(),
            preQuantity: preQty.toFixed(8),
            targetEntitlement: targetEntitlement.toFixed(8),
            targetQuantity: targetQty.toFixed(8),
            fractionalShares: fracShares.toFixed(8),
            fractionalHandling: fracMode,
            cashInLieuAmount: cilAmount.toFixed(2),
            targetBasis: targetBasis.toFixed(2),
          };

          // Target Instrument Processing (already locked in deterministic order above)
          const targetHolding =
            preLockedTargetHolding ||
            (await InvestmentHoldingsService.getOrCreateHolding(
              userId,
              acc.investmentAccountId,
              targetInstrumentId!,
              'INR',
              txClient
            ));

          const targetPrice = targetQty.gt(0) ? targetBasis.dividedBy(targetQty) : new Decimal(0);
          const targetTxMeta = {
            direction: 'IN',
            role: 'TARGET',
            corporateActionId: action.id,
            actionType: 'MERGER',
            sourceInstrumentId,
            targetInstrumentId,
            sourceQuantity: preQty.toFixed(8),
            targetQuantity: targetQty.toFixed(8),
            ratioNumerator: num.toString(),
            ratioDenominator: den.toString(),
            targetBasis: targetBasis.toFixed(2),
          };

          const targetTxRes = await txClient.query(
            `INSERT INTO investment_transactions (
               user_id, investment_account_id, instrument_id, holding_id,
               transaction_type, transaction_date, quantity, price,
               gross_amount, fees, taxes, net_amount, realized_pnl,
               notes, corporate_action_id, metadata, created_at, updated_at
             )
             VALUES ($1, $2, $3, $4, 'MERGER', $5, $6, $7, $8, 0.00, 0.00, $9, 0.00, $10, $11, $12, NOW(), NOW())
             RETURNING id`,
            [
              userId,
              acc.investmentAccountId,
              targetInstrumentId,
              targetHolding.id,
              action.effectiveDate,
              targetQty.toFixed(8),
              targetPrice.toFixed(2),
              targetBasis.toFixed(2),
              targetBasis.toFixed(2),
              `Merger: ${targetQty.toString()} shares received in exchange for ${preQty.toString()} ${sourceInstRow?.symbol || ''}`,
              action.id,
              JSON.stringify(targetTxMeta),
            ]
          );
          const targetTxId = targetTxRes.rows[0].id;

          // Cash-in-lieu movement if cilAmount > 0
          const cilAccountId = resolvedSourceAccountId || parsedActionMeta.sourceAccountId;
          if (cilAmount.gt(0) && cilAccountId) {
            const cmRecord = await InvestmentTransactionsService.recordCashMovement(
              userId,
              {
                investmentTransactionId: targetTxId,
                accountId: cilAccountId,
                direction: 'IN',
                amount: cilAmount,
                movementType: 'OTHER',
                transactionDate: action.effectiveDate,
                notes: `Merger cash in lieu: ${fracShares.toFixed(4)} shares @ ₹${cilPrice.toFixed(2)}`,
              },
              txClient
            );
            if (cmRecord) {
              recordedCashMovements.push(cmRecord);
              txMeta.cashMovementId = cmRecord.id;
              txMeta.cashMovementAmount = cilAmount.toFixed(2);
            }
          }

          // Target adjustment audit entry
          const targetAdjRes = await txClient.query(
            `INSERT INTO corporate_action_adjustments (
               id, corporate_action_id, user_id, investment_account_id, instrument_id,
               holding_id, investment_transaction_id, action_type,
               pre_quantity, post_quantity, quantity_change,
               pre_average_cost, post_average_cost,
               pre_invested_amount, post_invested_amount,
               details, applied_at
             )
             VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NOW())
             RETURNING id, corporate_action_id as "corporateActionId", user_id as "userId",
                       investment_account_id as "investmentAccountId", instrument_id as "instrumentId",
                       holding_id as "holdingId", investment_transaction_id as "investmentTransactionId",
                       action_type as "actionType", pre_quantity::text as "preQuantity",
                       post_quantity::text as "postQuantity", quantity_change::text as "quantityChange",
                       pre_average_cost::text as "preAverageCost", post_average_cost::text as "postAverageCost",
                       pre_invested_amount::text as "preInvestedAmount", post_invested_amount::text as "postInvestedAmount",
                       details, applied_at as "appliedAt"`,
            [
              action.id,
              userId,
              acc.investmentAccountId,
              targetInstrumentId,
              targetHolding.id,
              targetTxId,
              'MERGER',
              '0.00000000',
              targetQty.toFixed(8),
              targetQty.toFixed(8),
              '0.00',
              targetPrice.toFixed(2),
              '0.00',
              targetBasis.toFixed(2),
              JSON.stringify(targetTxMeta),
            ]
          );
          insertedAdjustments.push(targetAdjRes.rows[0]);

          // Rebuild target holding
          await InvestmentHoldingsService.rebuildHolding(
            userId,
            acc.investmentAccountId,
            targetInstrumentId!,
            txClient
          );
        } else if (action.actionType === 'DEMERGER' || action.actionType === 'SPIN_OFF') {
          const targetEntitlement = preQty.times(num).dividedBy(den);
          const floorShares = targetEntitlement.floor();
          const fracShares = targetEntitlement.minus(floorShares);
          const fracMode = action.fractionalHandling || parsedActionMeta.fractionalHandling || 'ROUND_DOWN';

          let targetQty = floorShares;
          let cilAmount = new Decimal(0);
          const cilPrice = new Decimal(action.cashInLieuPrice || parsedActionMeta.cashInLieuPrice || 0);

          if (fracMode === 'REJECT') {
            if (fracShares.gt(0)) {
              throw new Error(`Fractional share entitlement (${targetEntitlement.toString()}) encountered with REJECT fractional handling.`);
            }
            targetQty = targetEntitlement;
          } else if (fracMode === 'ROUND_DOWN') {
            targetQty = floorShares;
          } else if (fracMode === 'ROUND_NEAREST') {
            targetQty = targetEntitlement.round();
          } else if (fracMode === 'CASH_IN_LIEU') {
            targetQty = floorShares;
            if (fracShares.gt(0)) {
              cilAmount = fracShares.times(cilPrice).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
            }
          }

          const allocPercentVal = new Decimal(action.allocationPercent || parsedActionMeta.allocationPercent || 0);
          const rawTargetBasis = preInvested.times(allocPercentVal).dividedBy(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
          const targetBasis = Decimal.max(0, rawTargetBasis.minus(cilAmount));
          const parentBasis = preInvested.minus(rawTargetBasis); // Conserved exactly!

          postQty = preQty;
          qtyChange = new Decimal(0);
          postInvested = parentBasis;
          postAvgCost = postQty.gt(0) ? postInvested.dividedBy(postQty) : new Decimal(0);

          txType = action.actionType;
          txPrice = postAvgCost;
          txQty = new Decimal(0);
          txGross = rawTargetBasis;
          txNet = rawTargetBasis;
          txNotes = action.notes || `${action.actionType}: Cost basis carved out (${allocPercentVal.toString()}%) to ${targetInstRow?.symbol || ''}`;
          txMeta = {
            role: 'PARENT',
            corporateActionId: action.id,
            actionType: action.actionType,
            sourceInstrumentId,
            targetInstrumentId,
            allocationPercent: allocPercentVal.toString(),
            remainingBasis: parentBasis.toFixed(2),
            allocatedBasis: rawTargetBasis.toFixed(2),
            preInvestedAmount: preInvested.toFixed(2),
            postInvestedAmount: parentBasis.toFixed(2),
          };

          // Target Instrument Processing (already locked in deterministic order above)
          const targetHolding =
            preLockedTargetHolding ||
            (await InvestmentHoldingsService.getOrCreateHolding(
              userId,
              acc.investmentAccountId,
              targetInstrumentId!,
              'INR',
              txClient
            ));

          const targetPrice = targetQty.gt(0) ? targetBasis.dividedBy(targetQty) : new Decimal(0);
          const targetTxMeta = {
            role: 'TARGET',
            corporateActionId: action.id,
            actionType: action.actionType,
            sourceInstrumentId,
            targetInstrumentId,
            ratioNumerator: num.toString(),
            ratioDenominator: den.toString(),
            parentQuantity: preQty.toFixed(8),
            targetEntitlement: targetEntitlement.toFixed(8),
            targetQuantity: targetQty.toFixed(8),
            fractionalShares: fracShares.toFixed(8),
            fractionalHandling: fracMode,
            cashInLieuAmount: cilAmount.toFixed(2),
            allocationPercent: allocPercentVal.toString(),
            allocatedBasis: targetBasis.toFixed(2),
          };

          const targetTxRes = await txClient.query(
            `INSERT INTO investment_transactions (
               user_id, investment_account_id, instrument_id, holding_id,
               transaction_type, transaction_date, quantity, price,
               gross_amount, fees, taxes, net_amount, realized_pnl,
               notes, corporate_action_id, metadata, created_at, updated_at
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0.00, 0.00, $10, 0.00, $11, $12, $13, NOW(), NOW())
             RETURNING id`,
            [
              userId,
              acc.investmentAccountId,
              targetInstrumentId,
              targetHolding.id,
              action.actionType,
              action.effectiveDate,
              targetQty.toFixed(8),
              targetPrice.toFixed(2),
              targetBasis.toFixed(2),
              targetBasis.toFixed(2),
              `${action.actionType}: ${targetQty.toString()} shares received from ${sourceInstRow?.symbol || ''}`,
              action.id,
              JSON.stringify(targetTxMeta),
            ]
          );
          const targetTxId = targetTxRes.rows[0].id;

          // Cash-in-lieu movement if cilAmount > 0
          const cilAccountId = resolvedSourceAccountId || parsedActionMeta.sourceAccountId;
          if (cilAmount.gt(0) && cilAccountId) {
            const cmRecord = await InvestmentTransactionsService.recordCashMovement(
              userId,
              {
                investmentTransactionId: targetTxId,
                accountId: cilAccountId,
                direction: 'IN',
                amount: cilAmount,
                movementType: 'OTHER',
                transactionDate: action.effectiveDate,
                notes: `${action.actionType} cash in lieu: ${fracShares.toFixed(4)} shares @ ₹${cilPrice.toFixed(2)}`,
              },
              txClient
            );
            if (cmRecord) {
              recordedCashMovements.push(cmRecord);
              txMeta.cashMovementId = cmRecord.id;
              txMeta.cashMovementAmount = cilAmount.toFixed(2);
              txMeta.cashInLieuAmount = cilAmount.toFixed(2);
            }
          }

          // Target adjustment audit entry
          const targetAdjRes = await txClient.query(
            `INSERT INTO corporate_action_adjustments (
               id, corporate_action_id, user_id, investment_account_id, instrument_id,
               holding_id, investment_transaction_id, action_type,
               pre_quantity, post_quantity, quantity_change,
               pre_average_cost, post_average_cost,
               pre_invested_amount, post_invested_amount,
               details, applied_at
             )
             VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NOW())
             RETURNING id, corporate_action_id as "corporateActionId", user_id as "userId",
                       investment_account_id as "investmentAccountId", instrument_id as "instrumentId",
                       holding_id as "holdingId", investment_transaction_id as "investmentTransactionId",
                       action_type as "actionType", pre_quantity::text as "preQuantity",
                       post_quantity::text as "postQuantity", quantity_change::text as "quantityChange",
                       pre_average_cost::text as "preAverageCost", post_average_cost::text as "postAverageCost",
                       pre_invested_amount::text as "preInvestedAmount", post_invested_amount::text as "postInvestedAmount",
                       details, applied_at as "appliedAt"`,
            [
              action.id,
              userId,
              acc.investmentAccountId,
              targetInstrumentId,
              targetHolding.id,
              targetTxId,
              action.actionType,
              '0.00000000',
              targetQty.toFixed(8),
              targetQty.toFixed(8),
              '0.00',
              targetPrice.toFixed(2),
              '0.00',
              targetBasis.toFixed(2),
              JSON.stringify(targetTxMeta),
            ]
          );
          insertedAdjustments.push(targetAdjRes.rows[0]);

          // Rebuild target holding
          await InvestmentHoldingsService.rebuildHolding(
            userId,
            acc.investmentAccountId,
            targetInstrumentId!,
            txClient
          );
        }

        const accountSourceAccountId = (action.actionType === 'RIGHTS_ISSUE' && txGross.gt(0))
          ? (parsedActionMeta.accountSourceAccounts?.[acc.investmentAccountId] || resolvedSourceAccountId)
          : null;

        // 1. Record historical investment_transactions entry at action.effectiveDate (if units > 0 or not rights issue)
        let createdTxId: string | null = null;
        if (txQty.gt(0) || action.actionType !== 'RIGHTS_ISSUE') {
          const txInsertRes = await txClient.query(
            `INSERT INTO investment_transactions (
               user_id, investment_account_id, instrument_id, holding_id, source_account_id,
               transaction_type, transaction_date, quantity, price,
               gross_amount, fees, taxes, net_amount, realized_pnl,
               notes, corporate_action_id, metadata, created_at, updated_at
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 0.00, 0.00, $11, 0.00, $12, $13, $14, NOW(), NOW())
             RETURNING id`,
            [
              userId,
              acc.investmentAccountId,
              sourceInstrumentId,
              holding.id,
              accountSourceAccountId,
              txType,
              action.effectiveDate,
              txQty.toFixed(8),
              txPrice.toFixed(2),
              txGross.toFixed(2),
              txNet.toFixed(2),
              txNotes,
              action.id,
              JSON.stringify(txMeta),
            ]
          );
          createdTxId = txInsertRes.rows[0].id;
        }

        // Authoritative Cash Movement for Rights Issue subscription
        if (action.actionType === 'RIGHTS_ISSUE' && createdTxId && txGross.gt(0) && accountSourceAccountId) {
          const cmRecord = await InvestmentTransactionsService.recordCashMovement(
            userId,
            {
              investmentTransactionId: createdTxId,
              accountId: accountSourceAccountId,
              direction: 'OUT',
              amount: txGross,
              movementType: 'INVESTMENT_BUY',
              transactionDate: action.effectiveDate,
              notes: txNotes,
            },
            txClient
          );
          if (cmRecord) {
            recordedCashMovements.push(cmRecord);
            txMeta.sourceAccountId = accountSourceAccountId;
            txMeta.cashMovementId = cmRecord.id;
            txMeta.cashMovementAmount = txGross.toFixed(2);
          }
        }

        // 2. Record corporate_action_adjustments audit entry for source instrument
        const adjInsertRes = await txClient.query(
          `INSERT INTO corporate_action_adjustments (
             id, corporate_action_id, user_id, investment_account_id, instrument_id,
             holding_id, investment_transaction_id, action_type,
             pre_quantity, post_quantity, quantity_change,
             pre_average_cost, post_average_cost,
             pre_invested_amount, post_invested_amount,
             details, applied_at
           )
           VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NOW())
           RETURNING id, corporate_action_id as "corporateActionId", user_id as "userId",
                     investment_account_id as "investmentAccountId", instrument_id as "instrumentId",
                     holding_id as "holdingId", investment_transaction_id as "investmentTransactionId",
                     action_type as "actionType", pre_quantity::text as "preQuantity",
                     post_quantity::text as "postQuantity", quantity_change::text as "quantityChange",
                     pre_average_cost::text as "preAverageCost", post_average_cost::text as "postAverageCost",
                     pre_invested_amount::text as "preInvestedAmount", post_invested_amount::text as "postInvestedAmount",
                     details, applied_at as "appliedAt"`,
          [
            action.id,
            userId,
            acc.investmentAccountId,
            sourceInstrumentId,
            holding.id,
            createdTxId,
            action.actionType,
            preQty.toFixed(8),
            postQty.toFixed(8),
            qtyChange.toFixed(8),
            preAvgCost.toFixed(2),
            postAvgCost.toFixed(2),
            preInvested.toFixed(2),
            postInvested.toFixed(2),
            JSON.stringify(txMeta),
          ]
        );

        insertedAdjustments.push(adjInsertRes.rows[0]);

        // 3. Replay all transactions chronologically to rebuild source holding and synchronize subsequent SELLs
        await InvestmentHoldingsService.rebuildHolding(
          userId,
          acc.investmentAccountId,
          sourceInstrumentId,
          txClient
        );
      }

      // 5. Update corporate action status to APPLIED
      const updateActionRes = await txClient.query(
        `UPDATE corporate_actions
         SET status = 'APPLIED', applied_at = NOW(), updated_at = NOW(), error_message = NULL
         WHERE id = $1 AND user_id = $2
         RETURNING id, user_id as "userId", instrument_id as "instrumentId",
                   source_instrument_id as "sourceInstrumentId",
                   target_instrument_id as "targetInstrumentId",
                   action_type as "actionType", effective_date as "effectiveDate",
                   record_date as "recordDate", ratio_numerator::text as "ratioNumerator",
                   ratio_denominator::text as "ratioDenominator",
                   subscription_price::text as "subscriptionPrice",
                   new_instrument_id as "newInstrumentId",
                   allocation_method as "allocationMethod",
                   allocation_percent::text as "allocationPercent",
                   fractional_handling as "fractionalHandling",
                   cash_in_lieu_price::text as "cashInLieuPrice",
                   status, notes, metadata,
                   applied_at as "appliedAt", error_message as "errorMessage",
                   created_at as "createdAt", updated_at as "updatedAt"`,
        [action.id, userId]
      );

      const updatedAction: CorporateActionModel = updateActionRes.rows[0];

      // 6. Trigger TaxEngineService.replayUserTaxRealizations within this transaction
      await TaxEngineService.replayUserTaxRealizations(userId, txClient);

      return {
        corporateAction: updatedAction,
        adjustments: insertedAdjustments,
        cashMovements: recordedCashMovements,
        alreadyApplied: false,
      };
    });
  }

  /**
   * Get corporate actions with optional filtering by instrumentId and status.
   */
  static async getCorporateActions(
    userId: string,
    filters?: { instrumentId?: string; status?: string }
  ): Promise<CorporateActionModel[]> {
    const client = await getRawPgClient();
    const conditions: string[] = ['ca.user_id = $1'];
    const params: any[] = [userId];

    if (filters?.instrumentId) {
      params.push(filters.instrumentId);
      conditions.push(`ca.instrument_id = $${params.length}`);
    }

    if (filters?.status) {
      params.push(filters.status);
      conditions.push(`ca.status = $${params.length}`);
    }

    const res = await client.query(
      `SELECT ca.id, ca.user_id as "userId", ca.instrument_id as "instrumentId",
              ca.source_instrument_id as "sourceInstrumentId",
              ca.target_instrument_id as "targetInstrumentId",
              ca.action_type as "actionType", ca.effective_date as "effectiveDate",
              ca.record_date as "recordDate", ca.ratio_numerator::text as "ratioNumerator",
              ca.ratio_denominator::text as "ratioDenominator",
              ca.subscription_price::text as "subscriptionPrice",
              ca.new_instrument_id as "newInstrumentId",
              ca.allocation_method as "allocationMethod",
              ca.allocation_percent::text as "allocationPercent",
              ca.fractional_handling as "fractionalHandling",
              ca.cash_in_lieu_price::text as "cashInLieuPrice",
              ca.status, ca.notes, ca.metadata,
              ca.applied_at as "appliedAt", ca.error_message as "errorMessage",
              ca.created_at as "createdAt", ca.updated_at as "updatedAt",
              inst.symbol as "instrumentSymbol", inst.name as "instrumentName",
              target_inst.symbol as "targetInstrumentSymbol", target_inst.name as "targetInstrumentName"
       FROM corporate_actions ca
       JOIN investment_instruments inst ON ca.instrument_id = inst.id
       LEFT JOIN investment_instruments target_inst ON ca.target_instrument_id = target_inst.id
       WHERE ${conditions.join(' AND ')}
       ORDER BY ca.effective_date DESC, ca.created_at DESC`,
      params
    );

    return res.rows;
  }

  /**
   * Alias for getCorporateActions to support standard list naming convention
   */
  static async listCorporateActions(
    userId: string,
    filters?: { instrumentId?: string; status?: string }
  ): Promise<CorporateActionModel[]> {
    return this.getCorporateActions(userId, filters);
  }

  /**
   * Get single corporate action by ID, including adjustments.
   */
  static async getCorporateActionById(
    userId: string,
    id: string
  ): Promise<{ corporateAction: CorporateActionModel; adjustments: CorporateActionAdjustmentModel[]; cashMovements?: any[] } | null> {
    const client = await getRawPgClient();
    const actionRes = await client.query(
      `SELECT ca.id, ca.user_id as "userId", ca.instrument_id as "instrumentId",
              ca.source_instrument_id as "sourceInstrumentId",
              ca.target_instrument_id as "targetInstrumentId",
              ca.action_type as "actionType", ca.effective_date as "effectiveDate",
              ca.record_date as "recordDate", ca.ratio_numerator::text as "ratioNumerator",
              ca.ratio_denominator::text as "ratioDenominator",
              ca.subscription_price::text as "subscriptionPrice",
              ca.new_instrument_id as "newInstrumentId",
              ca.allocation_method as "allocationMethod",
              ca.allocation_percent::text as "allocationPercent",
              ca.fractional_handling as "fractionalHandling",
              ca.cash_in_lieu_price::text as "cashInLieuPrice",
              ca.status, ca.notes, ca.metadata,
              ca.applied_at as "appliedAt", ca.error_message as "errorMessage",
              ca.created_at as "createdAt", ca.updated_at as "updatedAt",
              inst.symbol as "instrumentSymbol", inst.name as "instrumentName",
              target_inst.symbol as "targetInstrumentSymbol", target_inst.name as "targetInstrumentName"
       FROM corporate_actions ca
       JOIN investment_instruments inst ON ca.instrument_id = inst.id
       LEFT JOIN investment_instruments target_inst ON ca.target_instrument_id = target_inst.id
       WHERE ca.id = $1 AND ca.user_id = $2`,
      [id, userId]
    );

    if (actionRes.rows.length === 0) {
      return null;
    }

    const adjustmentsRes = await client.query(
      `SELECT id, corporate_action_id as "corporateActionId", user_id as "userId",
              investment_account_id as "investmentAccountId", instrument_id as "instrumentId",
              holding_id as "holdingId", investment_transaction_id as "investmentTransactionId",
              action_type as "actionType", pre_quantity::text as "preQuantity",
              post_quantity::text as "postQuantity", quantity_change::text as "quantityChange",
              pre_average_cost::text as "preAverageCost", post_average_cost::text as "postAverageCost",
              pre_invested_amount::text as "preInvestedAmount", post_invested_amount::text as "postInvestedAmount",
              details, applied_at as "appliedAt"
       FROM corporate_action_adjustments
       WHERE corporate_action_id = $1 AND user_id = $2
       ORDER BY applied_at ASC`,
      [id, userId]
    );

    const cashMovementsRes = await client.query(
      `SELECT cm.id, cm.direction, cm.amount::text as "amount", cm.movement_type as "movementType",
              cm.account_id as "accountId", a.name as "accountName",
              cm.transaction_date as "transactionDate", cm.notes
       FROM investment_cash_movements cm
       JOIN accounts a ON a.id = cm.account_id
       JOIN investment_transactions tx ON tx.id = cm.investment_transaction_id
       WHERE tx.corporate_action_id = $1 AND tx.user_id = $2
       ORDER BY cm.transaction_date ASC, cm.created_at ASC`,
      [id, userId]
    );

    return {
      corporateAction: actionRes.rows[0],
      adjustments: adjustmentsRes.rows,
      cashMovements: cashMovementsRes.rows,
    };
  }

  /**
   * Get adjustments for a corporate action.
   */
  static async getCorporateActionAdjustments(
    userId: string,
    corporateActionId: string
  ): Promise<CorporateActionAdjustmentModel[]> {
    const client = await getRawPgClient();
    const res = await client.query(
      `SELECT id, corporate_action_id as "corporateActionId", user_id as "userId",
              investment_account_id as "investmentAccountId", instrument_id as "instrumentId",
              holding_id as "holdingId", investment_transaction_id as "investmentTransactionId",
              action_type as "actionType", pre_quantity::text as "preQuantity",
              post_quantity::text as "postQuantity", quantity_change::text as "quantityChange",
              pre_average_cost::text as "preAverageCost", post_average_cost::text as "postAverageCost",
              pre_invested_amount::text as "preInvestedAmount", post_invested_amount::text as "postInvestedAmount",
              details, applied_at as "appliedAt"
       FROM corporate_action_adjustments
       WHERE corporate_action_id = $1 AND user_id = $2
       ORDER BY applied_at ASC`,
      [corporateActionId, userId]
    );

    return res.rows;
  }
}

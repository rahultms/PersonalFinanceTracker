import { Decimal } from 'decimal.js';

export type CorporateActionType =
  | 'STOCK_SPLIT'
  | 'REVERSE_SPLIT'
  | 'BONUS'
  | 'RIGHTS_ISSUE'
  | 'MERGER'
  | 'DEMERGER'
  | 'SPIN_OFF';

export type FractionalHandlingMode = 'ROUND_DOWN' | 'ROUND_NEAREST' | 'CASH_IN_LIEU' | 'REJECT';
export type AllocationMethod = 'PERCENTAGE' | 'COST_RATIO' | 'MARKET_VALUE';

export type CorporateActionStatus = 'DRAFT' | 'VALIDATED' | 'APPLIED' | 'FAILED';

export interface CreateCorporateActionDto {
  instrumentId?: string;
  sourceInstrumentId?: string;
  newInstrumentId?: string | null;
  targetInstrumentId?: string | null;
  actionType: CorporateActionType;
  effectiveDate: string | Date;
  recordDate?: string | Date | null;
  ratioNumerator: string | number;
  ratioDenominator: string | number;
  subscriptionPrice?: string | number | null;
  subscribedQuantity?: string | number | null;
  accountSubscriptions?: Record<string, string | number> | null;
  sourceAccountId?: string | null;
  accountSourceAccounts?: Record<string, string> | null;
  allocationMethod?: AllocationMethod | string | null;
  allocationPercent?: string | number | null;
  fractionalHandling?: FractionalHandlingMode | string | null;
  cashInLieuPrice?: string | number | null;
  notes?: string | null;
  metadata?: Record<string, any> | string | null;
}

export interface AffectedHoldingPreview {
  holdingId: string;
  investmentAccountId: string;
  investmentAccountName: string;
  preQuantity: string;
  postQuantity: string;
  quantityChange: string;
  preAverageCost: string;
  postAverageCost: string;
  preInvestedAmount: string;
  postInvestedAmount: string;
  eligibleQuantity?: string;
  entitlement?: string;
  subscribedQuantity?: string;
  subscriptionPrice?: string;
  subscriptionCost?: string;
  sourceAccountId?: string | null;
  sourceAccountName?: string | null;
  sourceInstrumentId?: string;
  targetInstrumentId?: string;
  targetInstrumentSymbol?: string;
  targetInstrumentName?: string;
  targetEntitlement?: string;
  targetQuantity?: string;
  fractionalShares?: string;
  fractionalHandling?: string;
  cashInLieuAmount?: string;
  parentAllocatedBasis?: string;
  targetAllocatedBasis?: string;
  allocationPercent?: string;
}

export interface CorporateActionValidationResult {
  isValid: boolean;
  errors: string[];
  actionType: CorporateActionType;
  ratioNumerator: string;
  ratioDenominator: string;
  effectiveDate: string;
  recordDate?: string | null;
  affectedHoldingsCount: number;
  totalPreQuantity: string;
  totalPostQuantity: string;
  totalQuantityChange: string;
  totalEntitlement?: string;
  totalSubscribedQuantity?: string;
  subscriptionPrice?: string;
  totalSubscriptionCost?: string;
  sourceAccountId?: string | null;
  sourceAccountName?: string | null;
  sourceInstrumentId?: string;
  sourceInstrumentSymbol?: string;
  targetInstrumentId?: string;
  targetInstrumentSymbol?: string;
  targetInstrumentName?: string;
  totalTargetQuantity?: string;
  totalTargetEntitlement?: string;
  totalFractionalShares?: string;
  totalCashInLieuAmount?: string;
  allocationMethod?: string;
  allocationPercent?: string;
  fractionalHandling?: string;
  holdings: AffectedHoldingPreview[];
}

export interface CorporateActionModel {
  id: string;
  userId: string;
  instrumentId: string;
  sourceInstrumentId?: string | null;
  targetInstrumentId?: string | null;
  actionType: CorporateActionType;
  effectiveDate: Date;
  recordDate?: Date | null;
  ratioNumerator: string;
  ratioDenominator: string;
  subscriptionPrice?: string | null;
  newInstrumentId?: string | null;
  allocationMethod?: string | null;
  allocationPercent?: string | null;
  fractionalHandling?: string | null;
  cashInLieuPrice?: string | null;
  status: CorporateActionStatus;
  notes?: string | null;
  metadata?: string | null;
  appliedAt?: Date | null;
  errorMessage?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CorporateActionAdjustmentModel {
  id: string;
  corporateActionId: string;
  userId: string;
  investmentAccountId: string;
  instrumentId: string;
  holdingId?: string | null;
  investmentTransactionId?: string | null;
  actionType: CorporateActionType;
  preQuantity: string;
  postQuantity: string;
  quantityChange: string;
  preAverageCost: string;
  postAverageCost: string;
  preInvestedAmount: string;
  postInvestedAmount: string;
  details?: string | null;
  appliedAt: Date;
}

export interface ApplyCorporateActionResult {
  corporateAction: CorporateActionModel;
  adjustments: CorporateActionAdjustmentModel[];
  cashMovements?: any[];
  alreadyApplied?: boolean;
}

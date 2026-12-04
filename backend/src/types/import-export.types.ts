/**
 * Phase 8: Import / Export Types and Schemas
 */

export const IMPORT_EXPORT_VERSION = '1.0.0';

export interface ExportMetadata {
  version: string;
  exportedAt: string;
  source: string;
  user: {
    name: string;
    email: string;
    currency: string;
    timezone: string;
  };
}

export interface ExportAccount {
  exportId: string;
  name: string;
  type: string;
  institution?: string | null;
  openingBalance: string;
  currency: string;
  isActive: boolean;
}

export interface ExportCategory {
  exportId: string;
  name: string;
  type: 'INCOME' | 'EXPENSE';
  icon?: string;
  color?: string;
  isSystem: boolean;
}

export interface ExportAsset {
  exportId: string;
  name: string;
  assetType: string;
  purchaseValue: string;
  currentValue: string;
  purchaseDate: string;
  notes?: string | null;
  isActive: boolean;
}

export interface ExportLiability {
  exportId: string;
  name: string;
  type: string;
  principalAmount: string;
  outstandingAmount: string;
  interestRate?: string;
  emiAmount?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  notes?: string | null;
  isActive: boolean;
}

export interface ExportInvestmentAccount {
  exportId: string;
  name: string;
  platform: string;
  accountType: string;
  accountIdentifier?: string | null;
  currency: string;
  isActive: boolean;
}

export interface ExportInvestmentInstrument {
  exportId: string;
  name: string;
  instrumentType: string;
  symbol: string;
  isin?: string | null;
  exchange?: string | null;
  currency: string;
  assetClass: string;
  category?: string | null;
  taxAssetType?: string | null;
  metadata?: string | null;
  isActive: boolean;
}

export interface ExportMarketPrice {
  exportId?: string;
  instrumentSymbol: string;
  instrumentType: string;
  exchange?: string | null;
  isin?: string | null;
  price: string;
  currency: string;
  priceTimestamp: string;
  source: string;
}

export interface ExportTransaction {
  exportId: string;
  externalId?: string | null;
  accountName: string;
  destinationAccountName?: string | null;
  categoryName?: string | null;
  type: 'INCOME' | 'EXPENSE' | 'TRANSFER';
  amount: string;
  transactionDate: string;
  description: string;
  notes?: string | null;
}

export interface ExportInvestmentTransaction {
  exportId: string;
  externalId?: string | null;
  investmentAccountName: string;
  instrumentSymbol: string;
  instrumentType: string;
  exchange?: string | null;
  isin?: string | null;
  sourceBankName?: string | null;
  transactionType: 'BUY' | 'SELL' | 'DIVIDEND' | 'INTEREST' | 'FEE' | 'BONUS' | 'SPLIT';
  transactionDate: string;
  quantity?: string | null;
  price?: string | null;
  grossAmount?: string | null;
  fees?: string | null;
  taxes?: string | null;
  netAmount?: string | null;
  realizedPnl?: string | null;
  notes?: string | null;
}

export interface ExportCorporateAction {
  exportId: string;
  instrumentSymbol: string;
  actionType: string;
  effectiveDate: string;
  recordDate?: string | null;
  ratioNumerator: string;
  ratioDenominator: string;
  status: string;
  notes?: string | null;
  metadata?: string | null;
  appliedAt?: string | null;
}

export interface ExportSIPPlan {
  exportId: string;
  investmentAccountName: string;
  instrumentSymbol: string;
  instrumentType: string;
  sourceBankName: string;
  amount: string;
  frequency: string;
  startDate: string;
  nextDueDate?: string | null;
  endDate?: string | null;
  dayOfMonth?: number | null;
  status: string;
  notes?: string | null;
}

export interface ExportInvestmentGoal {
  exportId: string;
  name: string;
  goalType: string;
  targetAmount: string;
  targetDate: string;
  currentAmount?: string | null;
  initialAmount?: string | null;
  linkedInvestmentAccountName?: string | null;
  description?: string | null;
  status: string;
  priority?: string | null;
}

export interface ExportInstrumentIdentifierHistory {
  exportId?: string;
  instrumentSymbol?: string;
  instrumentType?: string;
  exchange?: string | null;
  identifierType: string;
  oldValue?: string | null;
  newValue: string;
  effectiveFrom: string;
  effectiveTo?: string | null;
  changeReason?: string | null;
  createdAt?: string;
}

export interface FullBackupPayload {
  metadata?: Partial<ExportMetadata>;
  accounts?: ExportAccount[];
  categories?: ExportCategory[];
  assets?: ExportAsset[];
  liabilities?: ExportLiability[];
  investmentAccounts?: ExportInvestmentAccount[];
  investmentInstruments?: ExportInvestmentInstrument[];
  instrumentIdentifierHistory?: ExportInstrumentIdentifierHistory[];
  marketPrices?: ExportMarketPrice[];
  transactions?: ExportTransaction[];
  investmentTransactions?: ExportInvestmentTransaction[];
  sipPlans?: ExportSIPPlan[];
  investmentGoals?: ExportInvestmentGoal[];
  corporateActions?: ExportCorporateAction[];
}

export interface ImportValidationIssue {
  level: 'ERROR' | 'WARNING';
  row?: number;
  entity: string;
  identifier?: string;
  field?: string;
  message: string;
}

export interface ImportPreviewItem {
  entity: string;
  identifier: string;
  action: 'CREATE' | 'SKIP' | 'UPDATE';
  summary: string;
  duplicateReason?: string;
  details: Record<string, any>;
}

export interface ImportPreviewResult {
  previewId: string;
  format: 'JSON' | 'CSV_TRANSACTIONS' | 'CSV_INVESTMENTS';
  summary: {
    totalRecords: number;
    toCreate: number;
    toSkip: number;
    errorCount: number;
    warningCount: number;
  };
  entityCounts: Record<
    string,
    {
      total: number;
      toCreate: number;
      toSkip: number;
      errors: number;
    }
  >;
  issues: ImportValidationIssue[];
  items: ImportPreviewItem[];
  canCommit: boolean;
}

export interface ImportCommitSummary {
  accounts: number;
  categories: number;
  assets: number;
  liabilities: number;
  investmentAccounts: number;
  investmentInstruments: number;
  marketPrices: number;
  transactions: number;
  investmentTransactions: number;
  sipPlans: number;
  investmentGoals: number;
}

export interface ImportCommitResult {
  success: boolean;
  message: string;
  summary: ImportCommitSummary;
  reconciliation?: any[];
}

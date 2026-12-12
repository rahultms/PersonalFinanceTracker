export type AccountType = 'BANK' | 'CASH' | 'CREDIT_CARD' | 'WALLET' | 'OTHER';
export type CategoryType = 'INCOME' | 'EXPENSE';
export type TransactionType = 'INCOME' | 'EXPENSE' | 'TRANSFER';
export type AssetType = 'PROPERTY' | 'VEHICLE' | 'GOLD' | 'ELECTRONICS' | 'OTHER';
export type LiabilityType = 'HOME_LOAN' | 'CAR_LOAN' | 'PERSONAL_LOAN' | 'CREDIT_CARD' | 'OTHER';

export type InvestmentAccountType = 'BROKER' | 'MUTUAL_FUND_PLATFORM' | 'BANK' | 'OTHER';
export type InvestmentInstrumentType =
  | 'STOCK'
  | 'MUTUAL_FUND'
  | 'ETF'
  | 'GOLD'
  | 'SGB'
  | 'FD'
  | 'RD'
  | 'BOND'
  | 'OTHER';
export type InvestmentTransactionType =
  | 'BUY'
  | 'SELL'
  | 'DIVIDEND'
  | 'INTEREST'
  | 'FEE'
  | 'BONUS'
  | 'SPLIT'
  | 'RIGHTS_ISSUE'
  | 'RIGHTS_SUBSCRIPTION'
  | 'MERGER'
  | 'DEMERGER'
  | 'SPIN_OFF'
  | 'OTHER';
export type SIPFrequency = 'MONTHLY' | 'QUARTERLY';
export type SIPStatus = 'ACTIVE' | 'PAUSED' | 'COMPLETED' | 'CANCELLED';

export interface User {
  id: string;
  name: string;
  email: string;
  currency: string;
  timezone: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface Account {
  id: string;
  userId: string;
  name: string;
  type: AccountType;
  institution?: string | null;
  openingBalance: string;
  currentBalance: string;
  currency: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Category {
  id: string;
  userId?: string | null;
  name: string;
  type: CategoryType;
  icon: string;
  color: string;
  isSystem: boolean;
  isActive: boolean;
  isUsed?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Transaction {
  id: string;
  userId: string;
  accountId: string;
  destinationAccountId?: string | null;
  categoryId?: string | null;
  investmentTransactionId?: string | null;
  type: TransactionType;
  amount: string;
  transactionDate: string;
  description: string;
  notes?: string | null;
  createdAt: string;
  updatedAt: string;
  accountName?: string;
  accountType?: AccountType;
  destinationAccountName?: string;
  categoryName?: string;
  categoryIcon?: string;
  categoryColor?: string;
}

export interface TransactionListResponse {
  items: Transaction[];
  total: number;
  limit: number;
  offset: number;
  page: number;
  totalPages: number;
}

export interface Asset {
  id: string;
  userId: string;
  name: string;
  assetType: AssetType;
  purchaseValue: string | null;
  currentValue: string;
  purchaseDate: string | null;
  notes?: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Liability {
  id: string;
  userId: string;
  name: string;
  type: LiabilityType;
  principalAmount: string;
  outstandingAmount: string;
  interestRate: string;
  emiAmount?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  notes?: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AssetAllocationItem {
  assetType: AssetType;
  label: string;
  value: number;
  percentage: number;
  count: number;
  color: string;
}

export interface AssetAllocationResponse {
  totalValue: string;
  totalPurchaseValue: string;
  totalGainLoss: string;
  totalGainLossPercentage: number;
  activeCount: number;
  allocations: AssetAllocationItem[];
}

export interface LiabilityBreakdownItem {
  type: LiabilityType;
  label: string;
  outstandingAmount: number;
  emiAmount: number;
  percentage: number;
  count: number;
  color: string;
}

export interface LiabilityBreakdownResponse {
  totalOutstanding: string;
  totalPrincipal: string;
  totalMonthlyEmi: string;
  activeCount: number;
  breakdown: LiabilityBreakdownItem[];
}

export interface NetWorthSummary {
  netWorth: string;
  totalAccountValue: string;
  liquidAssets: string;
  accountDebts: string;
  totalAssetValue: string;
  totalAssetPurchaseValue: string;
  totalAssetGainLoss: string;
  totalAssetGainLossPercentage: number;
  totalLiabilityValue: string;
  totalMonthlyEmi: string;
  investmentValue: string;
  accountsCount: number;
  assetsCount: number;
  liabilitiesCount: number;
}

export interface NetWorthPoint {
  month: string;
  fullDate: string;
  netWorth: number;
  assets: number;
  liabilities: number;
  savings: number;
}

export interface NetWorthTrendData {
  period: '6M' | '1Y';
  hasSufficientHistory?: boolean;
  percentageChange: number;
  isPositive: boolean;
  currentNetWorth: number;
  currentAssets: number;
  currentLiabilities: number;
  history: NetWorthPoint[];
}

export interface IncomeExpenseTrendPoint {
  month: string;
  fullLabel: string;
  income: number;
  expense: number;
  savings: number;
  savingsRate: number;
}

export interface ExpenseCategoryAllocation {
  categoryId: string;
  categoryName: string;
  categoryColor: string;
  categoryIcon: string;
  amount: number;
  percentage: number;
}

export interface ExpenseAllocationData {
  period: string;
  totalExpense: string;
  categories: ExpenseCategoryAllocation[];
}

export interface DashboardSummary {
  netWorth: string;
  totalAssets: string;
  totalLiabilities: string;
  totalAccountBalance: string;
  physicalAssetsValue: string;
  investmentValue?: string;
  monthlyIncome: string;
  monthlyExpenses: string;
  monthlySavings: string;
  savingsRate: number;
  recentTransactions: Transaction[];
  accountsCount: number;
  assetsCount: number;
  liabilitiesCount: number;
}

export interface InvestmentAccount {
  id: string;
  userId: string;
  name: string;
  platform?: string | null;
  accountType: InvestmentAccountType;
  accountIdentifier?: string | null;
  currency: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  holdingsCount?: number;
  currentValue?: string;
  investedAmount?: string;
}

export type MarketPriceSource =
  | 'MANUAL'
  | 'NSE'
  | 'BSE'
  | 'MUTUAL_FUND_PROVIDER'
  | 'AMFI'
  | 'MFAPI'
  | 'YAHOO_FINANCE'
  | 'FREE_STOCK_PROVIDER'
  | 'BROKER'
  | 'IMPORT'
  | 'DEMO'
  | 'OTHER';

export interface MarketPrice {
  id: string;
  instrumentId: string;
  price: string;
  currency: string;
  priceTimestamp: string;
  source: MarketPriceSource | string;
  createdAt: string;
}

export interface InvestmentInstrument {
  id: string;
  userId: string;
  name: string;
  instrumentType: InvestmentInstrumentType;
  symbol?: string | null;
  isin?: string | null;
  exchange?: string | null;
  currency: string;
  assetClass?: string | null;
  category?: string | null;
  metadata?: any;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  latestPrice?: MarketPrice | null;
}

export type InstrumentIdentifierType = 'SYMBOL' | 'ISIN';

export interface InstrumentIdentifierHistory {
  id: string;
  userId: string;
  instrumentId: string;
  identifierType: InstrumentIdentifierType;
  oldValue?: string | null;
  newValue: string;
  effectiveFrom: string;
  effectiveTo?: string | null;
  changeReason?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface IdentifierChangePreview {
  instrumentId: string;
  identifierType: InstrumentIdentifierType;
  currentValue?: string | null;
  proposedValue: string;
  effectiveDate: string;
  changeReason?: string | null;
  impact: {
    holdingQuantity: string;
    investedAmount: string;
    currentValue: string;
    transactionCount: number;
    earliestTransactionDate?: string | null;
    latestTransactionDate?: string | null;
    openFifoLotsCount: number;
    corporateActionCount: number;
  };
  canApply: boolean;
  warnings?: string[];
}

export interface InvestmentHolding {
  id: string;
  userId: string;
  investmentAccountId: string;
  instrumentId: string;
  quantity: string;
  averageCost: string;
  investedAmount: string;
  currentPrice: string;
  currentValue: string;
  currency: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  accountName?: string;
  accountType?: InvestmentAccountType;
  platform?: string | null;
  instrumentName?: string;
  instrumentType?: InvestmentInstrumentType;
  symbol?: string | null;
  isin?: string | null;
  exchange?: string | null;
  priceSource?: string | null;
  priceTimestamp?: string | null;
  unrealizedPnl?: string;
  unrealizedGainLoss?: string;
  unrealizedGainLossPercentage?: number;
  unrealizedReturnPercentage?: number;
  unrealizedReturnPct?: number;
  realizedPnl?: string;
  totalDividendIncome?: string;
  dividendIncome?: string;
  capitalPnl?: string;
  totalGain?: string;
  totalPnl?: string;
  totalReturnPercentage?: number;
}

export interface InvestmentTransaction {
  id: string;
  userId: string;
  investmentAccountId: string;
  instrumentId: string;
  holdingId?: string | null;
  sourceAccountId?: string | null;
  transactionType: InvestmentTransactionType;
  transactionDate: string;
  quantity: string;
  price: string;
  grossAmount: string;
  fees: string;
  taxes: string;
  netAmount: string;
  realizedPnl?: string | null;
  notes?: string | null;
  createdAt: string;
  updatedAt: string;
  accountName?: string;
  instrumentName?: string;
  instrumentType?: InvestmentInstrumentType;
  symbol?: string | null;
  sourceAccountName?: string;
}

export interface InvestmentTransactionListResponse {
  items: InvestmentTransaction[];
  total: number;
  limit: number;
  offset: number;
  page: number;
  totalPages: number;
}

export interface SIPPlan {
  id: string;
  userId: string;
  investmentAccountId: string;
  instrumentId: string;
  sourceAccountId?: string | null;
  amount: string;
  frequency: SIPFrequency;
  startDate: string;
  nextDueDate?: string | null;
  endDate?: string | null;
  status: SIPStatus;
  dayOfMonth?: number | null;
  notes?: string | null;
  createdAt: string;
  updatedAt: string;
  accountName?: string;
  instrumentName?: string;
  instrumentType?: InvestmentInstrumentType;
  symbol?: string | null;
  sourceAccountName?: string | null;
  latestPrice?: string | null;
  priceTimestamp?: string | null;
}

export interface SIPExecution {
  id: string;
  sipPlanId: string;
  userId: string;
  dueDate: string;
  executionDate: string;
  status: 'EXECUTED' | 'PRICE_UNAVAILABLE' | 'INSUFFICIENT_FUNDS' | 'ALREADY_EXECUTED' | 'INVALID_SIP' | 'ACCOUNT_UNAVAILABLE' | 'NOT_DUE' | 'FAILED';
  investmentTransactionId?: string | null;
  amount: string;
  quantity: string;
  price: string;
  failureReason?: string | null;
  createdAt: string;
  frequency?: string;
  dayOfMonth?: number | null;
  instrumentName?: string;
  instrumentType?: InvestmentInstrumentType;
  symbol?: string | null;
  accountName?: string;
}

export interface SIPExecutionResult {
  success: boolean;
  status: string;
  message: string;
  execution?: SIPExecution;
  transaction?: any;
  nextDueDate?: string;
  planStatus?: string;
}

export type XirrStatus =
  | 'SUCCESS'
  | 'INSUFFICIENT_CASH_FLOWS'
  | 'SAME_DAY_CASH_FLOWS'
  | 'NO_ROOT'
  | 'AMBIGUOUS'
  | 'INVALID_CASH_FLOWS'
  | 'NUMERICAL_FAILURE';

export interface PortfolioSummary {
  totalInvested: string;
  currentValue: string;
  realizedPnl: string;
  unrealizedPnl: string;
  capitalPnl: string;
  dividendIncome: string;
  interestIncome: string;
  investmentIncome?: string;
  totalDividendIncome?: string;
  totalInterestIncome?: string;
  totalFees?: string;
  totalGain: string;
  totalCapitalContributed?: string;
  absoluteReturnPct: number;
  openPositionReturnPct?: number;
  xirrPct: number | null;
  xirrStatus: XirrStatus;
  totalPnl?: string;
  totalProfitLoss: string;
  totalReturnsWithIncome?: string;
  absoluteReturnPercentage?: number;
  totalReturnPercentage?: number;
  returnPercentage: number;
  holdingsCount: number;
  accountsCount: number;
  sipsCount: number;
}

export interface AccountSummary {
  account: InvestmentAccount;
  totalInvested: string;
  currentValue: string;
  realizedPnl: string;
  unrealizedPnl: string;
  capitalPnl: string;
  dividendIncome: string;
  interestIncome: string;
  investmentIncome: string;
  totalFees: string;
  totalGain: string;
  totalCapitalContributed: string;
  absoluteReturnPct: number;
  xirrPct: number | null;
  xirrStatus: XirrStatus;
  holdingsCount: number;
}

export interface InstrumentAllocationItem {
  instrumentType: InvestmentInstrumentType;
  label: string;
  investedAmount: number;
  currentValue: number;
  percentage: number;
  count: number;
  color: string;
}

export interface PortfolioAllocationResponse {
  totalInvested: string;
  currentValue: string;
  totalProfitLoss: string;
  returnPercentage: number;
  allocations: InstrumentAllocationItem[];
}

export type AnalyticsPeriod = '1M' | '3M' | '6M' | '1Y' | '3Y' | '5Y' | 'ALL';

export type HistoricalPerformanceStatus =
  | 'AVAILABLE'
  | 'ESTIMATED'
  | 'INSUFFICIENT_HISTORY'
  | 'INSUFFICIENT_PRICE_DATA'
  | 'NO_DATA';

export interface HistoricalPerformancePoint {
  date: string;
  investedAmount: string;
  portfolioValue: string;
  netPnl: string;
  returnPct: number | null;
}

export interface PerformanceOverTime {
  period: AnalyticsPeriod;
  startDate: string;
  endDate: string;
  status: HistoricalPerformanceStatus;
  isEstimated?: boolean;
  message?: string;
  points: HistoricalPerformancePoint[];
  startValue?: string;
  endValue?: string;
  periodReturnPct?: number | null;
}

export interface ReturnBreakdown {
  realizedGain: string;
  unrealizedGain: string;
  capitalGain: string;
  dividendIncome: string;
  interestIncome: string;
  totalIncome: string;
  totalGain: string;
  capitalGainPct: number | null;
  incomePct: number | null;
}

export interface InstrumentAllocationDetail {
  instrumentId: string;
  symbol: string | null;
  name: string;
  instrumentType: InvestmentInstrumentType;
  currentValue: string;
  investedAmount: string;
  percentage: number;
  color: string;
}

export interface AnalyticsAssetAllocation {
  byAssetType: PortfolioAllocationResponse;
  byAccount: { totalValue: string; accounts: any[] };
  byInstrument: {
    totalValue: string;
    instruments: InstrumentAllocationDetail[];
  };
}

export interface PerformerHolding {
  id: string;
  instrumentId: string;
  symbol: string | null;
  name: string;
  instrumentType: InvestmentInstrumentType;
  exchange: string | null;
  accountName: string;
  platform: string;
  investedAmount: string;
  currentValue: string;
  unrealizedPnl: string;
  realizedPnl: string;
  dividendIncome: string;
  totalGain: string;
  returnPct: number | null;
  portfolioWeightPct: number;
}

export interface TopBottomPerformers {
  top: PerformerHolding[];
  bottom: PerformerHolding[];
  allRanked: PerformerHolding[];
}

export interface MonthlyActivityTrend {
  month: string;
  contributions: string;
  withdrawals: string;
  dividends: string;
  netFlow: string;
  transactionCount: number;
}

export interface InvestmentActivitySummary {
  totalContributions: string;
  totalWithdrawals: string;
  netInvestedCapital: string;
  buyCount: number;
  sellCount: number;
  dividendCount: number;
  totalDividendIncome: string;
  sipContributions: string;
  totalFeesAndTaxes: string;
  trends: MonthlyActivityTrend[];
}

export interface InvestmentAnalyticsResponse {
  summary: PortfolioSummary;
  performanceOverTime: PerformanceOverTime;
  returnBreakdown: ReturnBreakdown;
  assetAllocation: AnalyticsAssetAllocation;
  performers: TopBottomPerformers;
  activity: InvestmentActivitySummary;
  metadata: {
    period: AnalyticsPeriod;
    startDate: string;
    endDate: string;
    accountId?: string | null;
    asOfDate: string;
  };
}

export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
}

// Notification Types (SIP Notifications V1)
export type NotificationType = 'SIP_EXECUTED' | 'SIP_FAILED';

export interface SIPNotificationMetadata {
  amount?: string | number;
  instrumentName?: string;
  symbol?: string | null;
  quantity?: string | number;
  price?: string | number;
  frequency?: string | null;
  currency?: string | null;
  executionDate?: string | Date | null;
  failureReason?: string | null;
  [key: string]: unknown;
}

export interface AppNotification {
  id: string;
  userId: string;
  type: NotificationType | string;
  title: string;
  message: string;
  isRead: boolean;
  relatedEntityType?: string | null;
  relatedEntityId?: string | null;
  sipExecutionId?: string | null;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
  readAt?: string | null;
}

export interface NotificationListResponse {
  items: AppNotification[];
  total: number;
  unreadCount: number;
}

// Investment Goals Types
export type InvestmentGoalType =
  | 'EDUCATION'
  | 'HOME'
  | 'RETIREMENT'
  | 'VEHICLE'
  | 'EMERGENCY_FUND'
  | 'TRAVEL'
  | 'CUSTOM';

export type InvestmentGoalStatus = 'ACTIVE' | 'COMPLETED' | 'PAUSED' | 'ARCHIVED';
export type InvestmentGoalPriority = 'HIGH' | 'MEDIUM' | 'LOW';

export interface InvestmentGoal {
  id: string;
  userId: string;
  name: string;
  goalType: InvestmentGoalType;
  targetAmount: string;
  targetDate: string;
  currentAmount: string;
  initialAmount: string;
  linkedAccountId?: string | null;
  linkedAccountName?: string | null;
  linkedAccountPlatform?: string | null;
  description?: string | null;
  status: InvestmentGoalStatus;
  priority?: InvestmentGoalPriority | null;
  createdAt: string;
  updatedAt: string;

  // Computed Financial Metrics (server-calculated using Decimal.js)
  remainingAmount: string;
  progressPercentage: number;
  monthsRemaining: number;
  daysRemaining: number;
  timeRemainingLabel: string;
  monthlyContributionEstimate: string;
  isOverdue: boolean;
  isTargetDateReached: boolean;
  isTargetAchieved: boolean;
}

export interface InvestmentGoalsSummary {
  totalGoals: number;
  activeGoals: number;
  completedGoals: number;
  pausedGoals: number;
  archivedGoals: number;
  totalTargetAmount: string;
  totalCurrentAmount: string;
  totalRemainingAmount: string;
  overallProgressPercentage: number;
  nearestTargetDateGoal: InvestmentGoal | null;
  totalMonthlyRequiredContribution: string;
}

// ============================================================================
// YEARLY PERFORMANCE BY ASSET CATEGORY
// ============================================================================

export type InvestmentAssetClass =
  | 'Equity'
  | 'Debt'
  | 'Gold'
  | 'Silver'
  | 'Cash / Liquid'
  | 'Unclassified'
  | string;

export type InvestmentEquityCategory =
  | 'Large Cap'
  | 'Mid Cap'
  | 'Small Cap'
  | 'Flexi Cap'
  | 'Multi Cap'
  | 'Index'
  | 'ELSS'
  | 'International'
  | 'Sectoral / Thematic'
  | 'Unclassified'
  | string;

export interface YearlyCategoryInstrumentDetail {
  id: string;
  name: string;
  symbol: string | null;
  instrumentType: InvestmentInstrumentType;
  quantity: string;
  costBasis: string;
  yearEndPrice: string | null;
  yearEndValue: string | null;
  priceAvailable: boolean;
}

export interface YearlyCategoryPerformance {
  assetClass: string;
  category: string;
  contributions: string;
  withdrawals: string;
  endingCostBasis: string;
  yearStartValue: string | null;
  investedAmount: string; // Kept for backward compatibility, represents endingCostBasis
  yearEndValue: string | null;
  profitLoss: string | null;
  returnPercent: number | null;
  returnMethod: 'MODIFIED_DIETZ' | 'SIMPLE' | 'N/A';
  realizedPnl: string;
  unrealizedPnl: string | null;
  dividendIncome: string;
  totalGain: string | null;
  historicalPriceAvailable: boolean;
  priceStatus: 'AVAILABLE' | 'HISTORICAL_PRICE_UNAVAILABLE';
  instrumentsCount: number;
  instruments?: YearlyCategoryInstrumentDetail[];
}

export interface YearlyPerformanceSummary {
  totalContributions: string;
  totalWithdrawals: string;
  totalEndingCostBasis: string;
  totalYearStartValue: string | null;
  totalInvested: string; // Kept for backward compatibility, represents totalEndingCostBasis
  totalYearEndValue: string | null;
  totalProfitLoss: string | null;
  totalRealizedPnl: string;
  totalUnrealizedPnl: string | null;
  totalDividendIncome: string;
  returnPercent: number | null;
  allPricesAvailable: boolean;
}

export interface MultiYearAssetClassStat {
  yearEndValue: string | null;
  profitLoss: string | null;
  returnPercent: number | null;
  investedAmount: string;
}

export interface MultiYearComparisonItem {
  year: number;
  totalInvested: string; // Backward compatibility, represents totalEndingCostBasis
  totalEndingCostBasis?: string;
  totalYearEndValue: string | null;
  totalProfitLoss: string | null;
  returnPercent: number | null;
  byAssetClass: Record<string, MultiYearAssetClassStat>;
  allAssetClasses?: Record<string, MultiYearAssetClassStat>;
}

export interface YearlyPerformanceResponse {
  availableYears: number[];
  selectedYear: number;
  categories: YearlyCategoryPerformance[];
  summary: YearlyPerformanceSummary;
  byAssetClass?: Record<string, MultiYearAssetClassStat>;
  allAssetClasses?: Record<string, MultiYearAssetClassStat>;
  multiYearComparison: MultiYearComparisonItem[];
  metadata: {
    accountId?: string | null;
    assetClassFilter?: string | null;
    categoryFilter?: string | null;
    asOfDate: string;
    generatedAt: string;
  };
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
}

// ============================================================================
// PHASE 12A: INSURANCE MANAGEMENT TYPES
// ============================================================================

export type InsurancePolicyType =
  | 'HEALTH'
  | 'LIFE'
  | 'TERM'
  | 'VEHICLE'
  | 'HOME'
  | 'OTHER';

export type InsurancePremiumFrequency =
  | 'MONTHLY'
  | 'QUARTERLY'
  | 'HALF_YEARLY'
  | 'ANNUAL'
  | 'SINGLE';

export type InsuranceStoredStatus = 'ACTIVE' | 'LAPSED' | 'CANCELLED' | 'ARCHIVED';
export type InsuranceManualEditableStatus = 'ACTIVE' | 'LAPSED' | 'CANCELLED';
export type InsuranceEffectiveStatus =
  | 'ACTIVE'
  | 'EXPIRED'
  | 'LAPSED'
  | 'CANCELLED'
  | 'ARCHIVED';

export type InsuranceRenewalStatus =
  | 'CURRENT'
  | 'UPCOMING'
  | 'RENEWAL_OVERDUE'
  | 'EXPIRED'
  | 'LAPSED'
  | 'NOT_APPLICABLE';

export type InsuranceTermStatus = 'ACTIVE' | 'RENEWED' | 'EXPIRED' | 'CANCELLED';
export type InsuranceRenewalType = 'CONTIGUOUS' | 'EARLY' | 'GAP' | 'REINSTATEMENT';

export type InsurancePaymentMethod =
  | 'UPI'
  | 'NET_BANKING'
  | 'CREDIT_CARD'
  | 'DEBIT_CARD'
  | 'AUTO_DEBIT'
  | 'BANK_TRANSFER'
  | 'CHEQUE'
  | 'CASH'
  | 'OTHER';

export interface InsurancePolicy {
  id: string;
  userId: string;
  policyName: string;
  provider: string;
  policyNumber: string;
  policyType: InsurancePolicyType;
  insuredMembers: string | null;
  sumInsured: string;
  premiumAmount: string;
  premiumFrequency: InsurancePremiumFrequency;
  startDate: string;
  endDate: string;
  renewalDate: string;
  nomineeName: string | null;
  nomineeRelation: string | null;
  nomineeContact: string | null;
  notes: string | null;
  status: InsuranceStoredStatus;
  effectiveStatus: InsuranceEffectiveStatus;
  renewalStatus: InsuranceRenewalStatus;
  isTermExpired: boolean;
  daysUntilRenewal: number;
  daysUntilExpiry: number;
  archivedFromStatus: InsuranceManualEditableStatus | null;
  archivedAt: string | null;
  isActive: boolean;
  currentTermId: string | null;
  annualizedPremium: string;
  currentTermPaymentCount: number;
  isCurrentTermLocked: boolean;
  termCount: number;
  paymentCount: number;
  amendmentCount: number;
  totalPaidAmount: string;
  createdAt: string;
  updatedAt: string;
}

export interface InsurancePolicyTerm {
  id: string;
  userId: string;
  policyId: string;
  termNumber: number;
  startDate: string;
  endDate: string;
  renewalDate: string;
  sumInsured: string;
  premiumAmount: string;
  premiumFrequency: InsurancePremiumFrequency;
  termStatus: InsuranceTermStatus;
  renewedAt: string | null;
  notes: string | null;
  paymentCount: number;
  totalPaidAmount: string;
  gapDaysFromPreviousTerm: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface InsuranceTermSnapshot {
  startDate: string;
  endDate: string;
  renewalDate: string;
  sumInsured: string;
  premiumAmount: string;
  premiumFrequency: InsurancePremiumFrequency;
}

export interface InsuranceTermAmendment {
  id: string;
  userId: string;
  policyId: string;
  policyTermId: string;
  termNumber?: number;
  reason: string;
  previousValues: InsuranceTermSnapshot;
  newValues: InsuranceTermSnapshot;
  amendedAt: string;
}

export interface InsurancePremiumPayment {
  id: string;
  userId: string;
  policyId: string;
  policyTermId: string;
  policyName?: string;
  provider?: string;
  policyNumber?: string;
  policyType?: InsurancePolicyType;
  termNumber?: number;
  paymentDate: string;
  amountPaid: string;
  paymentMethod: InsurancePaymentMethod;
  referenceNumber: string | null;
  billingPeriodStart: string | null;
  billingPeriodEnd: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InsurancePolicyDetail extends InsurancePolicy {
  terms: InsurancePolicyTerm[];
  amendments: InsuranceTermAmendment[];
  payments: InsurancePremiumPayment[];
}

export interface InsuranceTypeDistributionItem {
  policyType: InsurancePolicyType;
  count: number;
  totalSumInsured: string;
  annualizedPremium: string;
  percentage: number;
}

export interface InsuranceDashboardData {
  asOfDate: string;
  renewalWindowDays: number;
  totalActivePolicies: number;
  totalSumInsured: string;
  annualizedPremium: string;
  totalPaidAllTime: string;
  totalPaidYtd: string;
  upcomingRenewalsCount: number;
  overdueRenewalsCount: number;
  expiredPoliciesCount: number;
  lapsedPoliciesCount: number;
  cancelledPoliciesCount: number;
  archivedPoliciesCount: number;
  distributionByType: InsuranceTypeDistributionItem[];
  upcomingRenewals: InsurancePolicy[];
  overdueRenewals: InsurancePolicy[];
  recentPayments: InsurancePremiumPayment[];
}

export interface InsuranceRenewalsData {
  asOfDate: string;
  windowDays: number;
  upcomingRenewals: InsurancePolicy[];
  overdueRenewals: InsurancePolicy[];
  expiredPolicies: InsurancePolicy[];
  lapsedPolicies: InsurancePolicy[];
}

export interface InsurancePaginatedResult<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface InsurancePolicyListParams {
  search?: string;
  policyType?: InsurancePolicyType;
  status?: InsuranceEffectiveStatus;
  storedStatus?: InsuranceStoredStatus;
  includeArchived?: boolean;
  sortBy?: 'renewalDate' | 'endDate' | 'premiumAmount' | 'sumInsured' | 'policyName' | 'createdAt';
  sortOrder?: 'asc' | 'desc';
  page?: number;
  limit?: number;
  renewalWindowDays?: number;
}

export interface InsurancePaymentListParams {
  policyId?: string;
  policyTermId?: string;
  paymentMethod?: InsurancePaymentMethod;
  startDate?: string;
  endDate?: string;
  page?: number;
  limit?: number;
}

export interface CreateInsurancePolicyPayload {
  policyName: string;
  provider: string;
  policyNumber: string;
  policyType: InsurancePolicyType;
  insuredMembers?: string | null;
  sumInsured: string;
  premiumAmount: string;
  premiumFrequency: InsurancePremiumFrequency;
  startDate: string;
  endDate: string;
  renewalDate: string;
  nomineeName?: string | null;
  nomineeRelation?: string | null;
  nomineeContact?: string | null;
  notes?: string | null;
  status?: InsuranceManualEditableStatus;
}

export interface UpdateInsurancePolicyPayload {
  policyName?: string;
  provider?: string;
  policyNumber?: string;
  policyType?: InsurancePolicyType;
  insuredMembers?: string | null;
  nomineeName?: string | null;
  nomineeRelation?: string | null;
  nomineeContact?: string | null;
  notes?: string | null;
  status?: InsuranceManualEditableStatus;
  sumInsured?: string;
  premiumAmount?: string;
  premiumFrequency?: InsurancePremiumFrequency;
  startDate?: string;
  endDate?: string;
  renewalDate?: string;
}

export interface AmendInsuranceTermPayload {
  reason: string;
  startDate?: string;
  endDate?: string;
  renewalDate?: string;
  sumInsured?: string;
  premiumAmount?: string;
  premiumFrequency?: InsurancePremiumFrequency;
}

export interface AmendInsuranceTermResult {
  policy: InsurancePolicy;
  term: InsurancePolicyTerm;
  amendment: InsuranceTermAmendment;
}

export interface RenewInsurancePolicyPayload {
  startDate: string;
  endDate: string;
  renewalDate: string;
  sumInsured?: string;
  premiumAmount?: string;
  premiumFrequency?: InsurancePremiumFrequency;
  notes?: string | null;
  reinstateLapsed?: boolean;
  idempotencyKey?: string | null;
}

export interface RenewInsurancePolicyResult {
  policy: InsurancePolicy;
  newTerm: InsurancePolicyTerm;
  previousTerm: InsurancePolicyTerm | null;
  gapDays: number;
  renewalType: InsuranceRenewalType;
  deduplicated: boolean;
}

export interface RecordInsurancePaymentPayload {
  paymentDate: string;
  amountPaid: string;
  paymentMethod: InsurancePaymentMethod;
  referenceNumber?: string | null;
  policyTermId?: string | null;
  billingPeriodStart?: string | null;
  billingPeriodEnd?: string | null;
  notes?: string | null;
  idempotencyKey?: string | null;
}

export interface RecordInsurancePaymentResult {
  payment: InsurancePremiumPayment;
  deduplicated: boolean;
  message: string;
}

export interface DeleteInsurancePolicyResult {
  action: 'ARCHIVED' | 'DELETED';
  message: string;
  policy: InsurancePolicy | null;
}



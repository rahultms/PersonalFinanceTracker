import {
  pgTable,
  text,
  timestamp,
  numeric,
  boolean,
  uuid,
  date,
  integer,
  unique,
  foreignKey,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

// Users table
export const users = pgTable('users', {
  id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  currency: text('currency').default('INR').notNull(),
  timezone: text('timezone').default('Asia/Kolkata').notNull(),
  tokenVersion: integer('token_version').default(1).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

/**
 * Accounts table (BANK, CASH, CREDIT_CARD, WALLET, OTHER)
 * 
 * ACCOUNT BALANCE ARCHITECTURE:
 * - `current_balance` is a high-performance cached ledger balance.
 * - The authoritative balance can be dynamically derived and verified via AccountBalanceReconciliationService:
 *   Authoritative Balance =
 *     Opening Balance
 *     + Normal Income (transactions WHERE type = 'INCOME')
 *     - Normal Expense (transactions WHERE type = 'EXPENSE')
 *     + Normal Transfer In (transactions WHERE type = 'TRANSFER' AND destination_account_id = account.id)
 *     - Normal Transfer Out (transactions WHERE type = 'TRANSFER' AND account_id = account.id)
 *     + Investment Cash In (investment_cash_movements WHERE direction = 'IN' AND account_id = account.id)
 *     - Investment Cash Out (investment_cash_movements WHERE direction = 'OUT' AND account_id = account.id)
 */
export const accounts = pgTable('accounts', {
  id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  name: text('name').notNull(),
  type: text('type').notNull(), // 'BANK' | 'CASH' | 'CREDIT_CARD' | 'WALLET' | 'OTHER'
  institution: text('institution'),
  openingBalance: numeric('opening_balance', { precision: 18, scale: 2 }).default('0.00').notNull(),
  currentBalance: numeric('current_balance', { precision: 18, scale: 2 }).default('0.00').notNull(),
  currency: text('currency').default('INR').notNull(),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Categories table (INCOME, EXPENSE)
export const categories = pgTable('categories', {
  id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }), // null for system categories
  name: text('name').notNull(),
  type: text('type').notNull(), // 'INCOME' | 'EXPENSE'
  icon: text('icon').default('Tag').notNull(),
  color: text('color').default('#6366F1').notNull(),
  isSystem: boolean('is_system').default(false).notNull(),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Transactions table (INCOME, EXPENSE, TRANSFER)
export const transactions = pgTable('transactions', {
  id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  accountId: uuid('account_id').references(() => accounts.id, { onDelete: 'cascade' }),
  destinationAccountId: uuid('destination_account_id').references(() => accounts.id, { onDelete: 'set null' }),
  categoryId: uuid('category_id').references(() => categories.id, { onDelete: 'set null' }),
  investmentTransactionId: uuid('investment_transaction_id').references(() => investmentTransactions.id, { onDelete: 'set null' }),
  type: text('type').notNull(), // 'INCOME' | 'EXPENSE' | 'TRANSFER'
  amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
  transactionDate: timestamp('transaction_date', { withTimezone: true }).notNull(),
  description: text('description').notNull(),
  notes: text('notes'),
  externalId: text('external_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Assets table (PROPERTY, VEHICLE, GOLD, ELECTRONICS, OTHER)
export const assets = pgTable('assets', {
  id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  name: text('name').notNull(),
  assetType: text('asset_type').notNull(), // 'PROPERTY' | 'VEHICLE' | 'GOLD' | 'ELECTRONICS' | 'OTHER'
  purchaseValue: numeric('purchase_value', { precision: 18, scale: 2 }).notNull(),
  currentValue: numeric('current_value', { precision: 18, scale: 2 }).notNull(),
  purchaseDate: timestamp('purchase_date', { withTimezone: true }).notNull(),
  notes: text('notes'),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Liabilities table (HOME_LOAN, CAR_LOAN, PERSONAL_LOAN, CREDIT_CARD, OTHER)
export const liabilities = pgTable('liabilities', {
  id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  name: text('name').notNull(),
  type: text('type').notNull(), // 'HOME_LOAN' | 'CAR_LOAN' | 'PERSONAL_LOAN' | 'CREDIT_CARD' | 'OTHER'
  principalAmount: numeric('principal_amount', { precision: 18, scale: 2 }).notNull(),
  outstandingAmount: numeric('outstanding_amount', { precision: 18, scale: 2 }).notNull(),
  interestRate: numeric('interest_rate', { precision: 5, scale: 2 }).notNull(), // e.g. 8.50
  emiAmount: numeric('emi_amount', { precision: 18, scale: 2 }),
  startDate: timestamp('start_date', { withTimezone: true }),
  endDate: timestamp('end_date', { withTimezone: true }),
  notes: text('notes'),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Net Worth Snapshots table
export const netWorthSnapshots = pgTable('net_worth_snapshots', {
  id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  snapshotDate: date('snapshot_date').notNull(), // PostgreSQL DATE type
  accountValue: numeric('account_value', { precision: 18, scale: 2 }).default('0.00').notNull(),
  assetValue: numeric('asset_value', { precision: 18, scale: 2 }).default('0.00').notNull(),
  liabilityValue: numeric('liability_value', { precision: 18, scale: 2 }).default('0.00').notNull(),
  investmentValue: numeric('investment_value', { precision: 18, scale: 2 }).default('0.00').notNull(),
  netWorth: numeric('net_worth', { precision: 18, scale: 2 }).default('0.00').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// Investment Accounts table (BROKER, MUTUAL_FUND_PLATFORM, BANK, OTHER)
export const investmentAccounts = pgTable('investment_accounts', {
  id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  name: text('name').notNull(),
  platform: text('platform'), // e.g. 'Zerodha', 'Groww', 'Upstox', 'Angel One', 'MF Central'
  accountType: text('account_type').notNull(), // 'BROKER' | 'MUTUAL_FUND_PLATFORM' | 'BANK' | 'OTHER'
  accountIdentifier: text('account_identifier'),
  currency: text('currency').default('INR').notNull(),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Investment Instruments table (STOCK, MUTUAL_FUND, ETF, GOLD, SGB, FD, RD, BOND, OTHER)
export const investmentInstruments = pgTable('investment_instruments', {
  id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  name: text('name').notNull(),
  instrumentType: text('instrument_type').notNull(), // 'STOCK' | 'MUTUAL_FUND' | 'ETF' | 'GOLD' | 'SGB' | 'FD' | 'RD' | 'BOND' | 'OTHER'
  symbol: text('symbol'),
  isin: text('isin'),
  exchange: text('exchange'),
  currency: text('currency').default('INR').notNull(),
  assetClass: text('asset_class'),
  category: text('category'),
  taxAssetType: text('tax_asset_type'), // 'EQUITY_LISTED' | 'EQUITY_ETF' | 'EQUITY_MUTUAL_FUND' | 'DEBT_MUTUAL_FUND' | 'DEBT_OTHER' | 'GOLD_ETF' | 'GOLD_OTHER' | 'SILVER_ETF' | 'SILVER_OTHER' | 'OTHER'
  isEquityEligible112a: boolean('is_equity_eligible_112a'),
  sttPaid: boolean('stt_paid'),
  metadata: text('metadata'),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Instrument Identifier History table (PHASE 10.4: Symbol / ISIN Changes)
export const instrumentIdentifierHistory = pgTable('instrument_identifier_history', {
  id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  instrumentId: uuid('instrument_id').references(() => investmentInstruments.id, { onDelete: 'cascade' }).notNull(),
  identifierType: text('identifier_type').notNull(), // 'SYMBOL' | 'ISIN'
  oldValue: text('old_value'),
  newValue: text('new_value').notNull(),
  effectiveFrom: timestamp('effective_from', { withTimezone: true }).notNull(),
  effectiveTo: timestamp('effective_to', { withTimezone: true }),
  changeReason: text('change_reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Investment Holdings table
export const investmentHoldings = pgTable('investment_holdings', {
  id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  investmentAccountId: uuid('investment_account_id').references(() => investmentAccounts.id, { onDelete: 'cascade' }).notNull(),
  instrumentId: uuid('instrument_id').references(() => investmentInstruments.id, { onDelete: 'restrict' }).notNull(),
  quantity: numeric('quantity', { precision: 24, scale: 8 }).default('0').notNull(),
  averageCost: numeric('average_cost', { precision: 18, scale: 2 }).default('0.00').notNull(),
  investedAmount: numeric('invested_amount', { precision: 18, scale: 2 }).default('0.00').notNull(),
  currentPrice: numeric('current_price', { precision: 18, scale: 2 }).default('0.00').notNull(),
  currentValue: numeric('current_value', { precision: 18, scale: 2 }).default('0.00').notNull(),
  currency: text('currency').default('INR').notNull(),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Corporate Actions table (PHASE 10.1: Stock Split, Reverse Split, Bonus; PHASE 10.2: Rights Issue; PHASE 10.3: Merger, Demerger, Spin-off)
export const corporateActions = pgTable('corporate_actions', {
  id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  instrumentId: uuid('instrument_id').references(() => investmentInstruments.id, { onDelete: 'restrict' }).notNull(),
  sourceInstrumentId: uuid('source_instrument_id').references(() => investmentInstruments.id, { onDelete: 'set null' }),
  targetInstrumentId: uuid('target_instrument_id').references(() => investmentInstruments.id, { onDelete: 'set null' }),
  actionType: text('action_type').notNull(), // 'STOCK_SPLIT' | 'REVERSE_SPLIT' | 'BONUS' | 'RIGHTS_ISSUE' | 'MERGER' | 'DEMERGER' | 'SPIN_OFF'
  effectiveDate: timestamp('effective_date', { withTimezone: true }).notNull(),
  recordDate: timestamp('record_date', { withTimezone: true }),
  ratioNumerator: numeric('ratio_numerator', { precision: 24, scale: 8 }).notNull(),
  ratioDenominator: numeric('ratio_denominator', { precision: 24, scale: 8 }).notNull(),
  subscriptionPrice: numeric('subscription_price', { precision: 18, scale: 2 }),
  newInstrumentId: uuid('new_instrument_id').references(() => investmentInstruments.id, { onDelete: 'set null' }),
  allocationMethod: text('allocation_method'),
  allocationPercent: numeric('allocation_percent', { precision: 8, scale: 4 }),
  fractionalHandling: text('fractional_handling'),
  cashInLieuPrice: numeric('cash_in_lieu_price', { precision: 18, scale: 2 }),
  status: text('status').default('DRAFT').notNull(), // 'DRAFT' | 'VALIDATED' | 'APPLIED' | 'FAILED'
  notes: text('notes'),
  metadata: text('metadata'),
  appliedAt: timestamp('applied_at', { withTimezone: true }),
  errorMessage: text('error_message'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

/**
 * Investment Transactions table (BUY, SELL, DIVIDEND, INTEREST, FEE, BONUS, SPLIT, OTHER)
 * 
 * CASH MOVEMENT ARCHITECTURE:
 * - Cash flows are recorded exclusively through first-class `investment_cash_movements` (OUT for BUY/FEE, IN for SELL/DIVIDEND/INTEREST).
 * - Legacy `financial_transaction_id` is deprecated and not present in active ORM schema; existing databases with non-null legacy data are safely preserved by migration routines.
 */
export const investmentTransactions = pgTable('investment_transactions', {
  id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  investmentAccountId: uuid('investment_account_id').references(() => investmentAccounts.id, { onDelete: 'cascade' }).notNull(),
  instrumentId: uuid('instrument_id').references(() => investmentInstruments.id, { onDelete: 'restrict' }).notNull(),
  holdingId: uuid('holding_id').references(() => investmentHoldings.id, { onDelete: 'set null' }),
  sourceAccountId: uuid('source_account_id').references(() => accounts.id, { onDelete: 'set null' }),
  transactionType: text('transaction_type').notNull(), // 'BUY' | 'SELL' | 'DIVIDEND' | 'INTEREST' | 'FEE' | 'BONUS' | 'SPLIT' | 'OTHER'
  transactionDate: timestamp('transaction_date', { withTimezone: true }).notNull(),
  quantity: numeric('quantity', { precision: 24, scale: 8 }).default('0').notNull(),
  price: numeric('price', { precision: 18, scale: 2 }).default('0.00').notNull(),
  grossAmount: numeric('gross_amount', { precision: 18, scale: 2 }).default('0.00').notNull(),
  fees: numeric('fees', { precision: 18, scale: 2 }).default('0.00').notNull(),
  taxes: numeric('taxes', { precision: 18, scale: 2 }).default('0.00').notNull(),
  netAmount: numeric('net_amount', { precision: 18, scale: 2 }).default('0.00').notNull(),
  realizedPnl: numeric('realized_pnl', { precision: 18, scale: 2 }).default('0.00').notNull(),
  notes: text('notes'),
  externalId: text('external_id'),
  corporateActionId: uuid('corporate_action_id').references(() => corporateActions.id, { onDelete: 'set null' }),
  metadata: text('metadata'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Investment Cash Movements table (OUT, IN)
export const investmentCashMovements = pgTable('investment_cash_movements', {
  id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  investmentTransactionId: uuid('investment_transaction_id').references(() => investmentTransactions.id, { onDelete: 'restrict' }).notNull(),
  accountId: uuid('account_id').references(() => accounts.id, { onDelete: 'restrict' }).notNull(),
  direction: text('direction').notNull(), // 'OUT' | 'IN'
  amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
  movementType: text('movement_type').notNull(), // 'INVESTMENT_BUY' | 'INVESTMENT_SELL' | 'DIVIDEND' | 'INTEREST' | 'FEE' | 'OTHER'
  transactionDate: timestamp('transaction_date', { withTimezone: true }).notNull(),
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// SIP Plans table (MONTHLY, QUARTERLY)
export const sipPlans = pgTable('sip_plans', {
  id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  investmentAccountId: uuid('investment_account_id').references(() => investmentAccounts.id, { onDelete: 'cascade' }).notNull(),
  instrumentId: uuid('instrument_id').references(() => investmentInstruments.id, { onDelete: 'restrict' }).notNull(),
  sourceAccountId: uuid('source_account_id').references(() => accounts.id, { onDelete: 'restrict' }).notNull(),
  amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
  frequency: text('frequency').notNull(), // 'MONTHLY' | 'QUARTERLY'
  startDate: timestamp('start_date', { withTimezone: true }).notNull(),
  nextDueDate: timestamp('next_due_date', { withTimezone: true }),
  endDate: timestamp('end_date', { withTimezone: true }),
  status: text('status').default('ACTIVE').notNull(), // 'ACTIVE' | 'PAUSED' | 'COMPLETED' | 'CANCELLED'
  dayOfMonth: integer('day_of_month'),
  notes: text('notes'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// SIP Executions table (PHASE 2E.3: SIP Management & Execution)
export const sipExecutions = pgTable('sip_executions', {
  id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
  sipPlanId: uuid('sip_plan_id').references(() => sipPlans.id, { onDelete: 'cascade' }).notNull(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  dueDate: timestamp('due_date', { withTimezone: true }).notNull(),
  executionDate: timestamp('execution_date', { withTimezone: true }).defaultNow().notNull(),
  status: text('status').notNull(), // 'EXECUTED' | 'PRICE_UNAVAILABLE' | 'INSUFFICIENT_FUNDS' | 'ALREADY_EXECUTED' | 'INVALID_SIP' | 'ACCOUNT_UNAVAILABLE' | 'FAILED'
  investmentTransactionId: uuid('investment_transaction_id').references(() => investmentTransactions.id, { onDelete: 'set null' }),
  amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
  quantity: numeric('quantity', { precision: 24, scale: 8 }).default('0').notNull(),
  price: numeric('price', { precision: 24, scale: 4 }).default('0').notNull(),
  failureReason: text('failure_reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// Market Prices table (PHASE 2C: Instrument & Market Data Foundation)
export const marketPrices = pgTable('market_prices', {
  id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
  instrumentId: uuid('instrument_id').references(() => investmentInstruments.id, { onDelete: 'cascade' }).notNull(),
  price: numeric('price', { precision: 24, scale: 4 }).notNull(),
  currency: text('currency').default('INR').notNull(),
  priceTimestamp: timestamp('price_timestamp', { withTimezone: true }).notNull(),
  source: text('source').default('MANUAL').notNull(), // 'MANUAL' | 'NSE' | 'BSE' | 'MUTUAL_FUND_PROVIDER' | 'AMFI' | 'YAHOO_FINANCE' | 'BROKER' | 'OTHER'
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// Notifications table (SIP Notifications V1)
export const notifications = pgTable('notifications', {
  id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  type: text('type').notNull(), // 'SIP_EXECUTED' | 'SIP_FAILED'
  title: text('title').notNull(),
  message: text('message').notNull(),
  isRead: boolean('is_read').default(false).notNull(),
  relatedEntityType: text('related_entity_type'), // 'SIP_EXECUTION' | 'SIP_PLAN'
  relatedEntityId: uuid('related_entity_id'),
  sipExecutionId: uuid('sip_execution_id').references(() => sipExecutions.id, { onDelete: 'cascade' }),
  metadata: text('metadata'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  readAt: timestamp('read_at', { withTimezone: true }),
});

// Investment Goals table
export const investmentGoals = pgTable('investment_goals', {
  id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  name: text('name').notNull(),
  goalType: text('goal_type').notNull(), // 'EDUCATION' | 'HOME' | 'RETIREMENT' | 'VEHICLE' | 'EMERGENCY_FUND' | 'TRAVEL' | 'CUSTOM'
  targetAmount: numeric('target_amount', { precision: 18, scale: 2 }).notNull(),
  targetDate: timestamp('target_date', { withTimezone: true }).notNull(),
  currentAmount: numeric('current_amount', { precision: 18, scale: 2 }).default('0.00').notNull(),
  initialAmount: numeric('initial_amount', { precision: 18, scale: 2 }).default('0.00').notNull(),
  linkedAccountId: uuid('linked_account_id').references(() => investmentAccounts.id, { onDelete: 'set null' }),
  description: text('description'),
  status: text('status').default('ACTIVE').notNull(), // 'ACTIVE' | 'COMPLETED' | 'PAUSED' | 'ARCHIVED'
  priority: text('priority').default('MEDIUM'), // 'HIGH' | 'MEDIUM' | 'LOW'
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Tax Realizations table (PHASE 9: Tax & Capital Gains)
export const taxRealizations = pgTable('tax_realizations', {
  id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  investmentAccountId: uuid('investment_account_id').references(() => investmentAccounts.id, { onDelete: 'cascade' }).notNull(),
  instrumentId: uuid('instrument_id').references(() => investmentInstruments.id, { onDelete: 'restrict' }).notNull(),
  sellTransactionId: uuid('sell_transaction_id').references(() => investmentTransactions.id, { onDelete: 'cascade' }).notNull(),
  buyTransactionId: uuid('buy_transaction_id').references(() => investmentTransactions.id, { onDelete: 'cascade' }),
  lotIndex: integer('lot_index').default(0).notNull(),
  matchedQuantity: numeric('matched_quantity', { precision: 24, scale: 8 }).notNull(),
  acquisitionDate: timestamp('acquisition_date', { withTimezone: true }).notNull(),
  disposalDate: timestamp('disposal_date', { withTimezone: true }).notNull(),
  acquisitionPrice: numeric('acquisition_price', { precision: 18, scale: 2 }).notNull(),
  disposalPrice: numeric('disposal_price', { precision: 18, scale: 2 }).notNull(),
  costBasis: numeric('cost_basis', { precision: 18, scale: 2 }).notNull(),
  acquisitionCost: numeric('acquisition_cost', { precision: 18, scale: 2 }).default('0.00').notNull(),
  saleProceeds: numeric('sale_proceeds', { precision: 18, scale: 2 }).notNull(),
  acquisitionExpenses: numeric('acquisition_expenses', { precision: 18, scale: 2 }).default('0.00').notNull(),
  transferExpenses: numeric('transfer_expenses', { precision: 18, scale: 2 }).default('0.00').notNull(),
  applicableFees: numeric('applicable_fees', { precision: 18, scale: 2 }).default('0.00').notNull(),
  deductibleExpenses: numeric('deductible_expenses', { precision: 18, scale: 2 }).default('0.00').notNull(),
  nonDeductibleStt: numeric('non_deductible_stt', { precision: 18, scale: 2 }).default('0.00').notNull(),
  realizedGain: numeric('realized_gain', { precision: 18, scale: 2 }).notNull(),
  holdingPeriodDays: integer('holding_period_days').notNull(),
  classification: text('classification').notNull(), // 'SHORT_TERM' | 'LONG_TERM'
  taxAssetType: text('tax_asset_type').notNull(),
  assetClass: text('asset_class').notNull(), // 'EQUITY' | 'DEBT' | 'GOLD' | 'SILVER' | 'OTHER'
  taxYear: text('tax_year').notNull(), // e.g. 'FY 2025-26'
  taxRuleVersion: text('tax_rule_version').notNull(), // 'IN_TAX_PRE_JULY_2024' | 'IN_TAX_POST_JULY_2024' | 'IN_TAX_FY_2026_27'
  applicableTaxRate: text('applicable_tax_rate').notNull(), // '12.5%' | '20%' | 'SLAB_RATE' | 'UNRESOLVED'
  resolutionStatus: text('resolution_status').default('RESOLVED').notNull(), // 'RESOLVED' | 'UNRESOLVED_ACQUISITION' | 'UNRESOLVED_TAX_CLASSIFICATION'
  unresolvedReason: text('unresolved_reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Corporate Action Adjustments table (PHASE 10.1: Audit record for holding and lot adjustments)
export const corporateActionAdjustments = pgTable('corporate_action_adjustments', {
  id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
  corporateActionId: uuid('corporate_action_id').references(() => corporateActions.id, { onDelete: 'cascade' }).notNull(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  investmentAccountId: uuid('investment_account_id').references(() => investmentAccounts.id, { onDelete: 'cascade' }).notNull(),
  instrumentId: uuid('instrument_id').references(() => investmentInstruments.id, { onDelete: 'restrict' }).notNull(),
  holdingId: uuid('holding_id').references(() => investmentHoldings.id, { onDelete: 'set null' }),
  investmentTransactionId: uuid('investment_transaction_id').references(() => investmentTransactions.id, { onDelete: 'set null' }),
  actionType: text('action_type').notNull(),
  preQuantity: numeric('pre_quantity', { precision: 24, scale: 8 }).notNull(),
  postQuantity: numeric('post_quantity', { precision: 24, scale: 8 }).notNull(),
  quantityChange: numeric('quantity_change', { precision: 24, scale: 8 }).notNull(),
  preAverageCost: numeric('pre_average_cost', { precision: 18, scale: 2 }).notNull(),
  postAverageCost: numeric('post_average_cost', { precision: 18, scale: 2 }).notNull(),
  preInvestedAmount: numeric('pre_invested_amount', { precision: 18, scale: 2 }).notNull(),
  postInvestedAmount: numeric('post_invested_amount', { precision: 18, scale: 2 }).notNull(),
  details: text('details'),
  appliedAt: timestamp('applied_at', { withTimezone: true }).defaultNow().notNull(),
});

// Revoked JWT tokens table (Phase 11B.1: Logout & token revocation)
export const revokedTokens = pgTable('revoked_tokens', {
  jti: uuid('jti').primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }).defaultNow().notNull(),
});

// Password Reset OTP records table (Phase 11B.1: Single-use hashed OTPs with expiry & attempt limits)
export const passwordResetOtps = pgTable('password_reset_otps', {
  id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
  email: text('email').notNull(),
  otpHash: text('otp_hash').notNull(),
  resetTokenHash: text('reset_token_hash'),
  attempts: integer('attempts').default(0).notNull(),
  maxAttempts: integer('max_attempts').default(5).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  invalidatedAt: timestamp('invalidated_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// Password Reset Cooldowns table (Phase 11B.1.1: Uniform anti-enumeration resend cooldown for all emails)
export const passwordResetCooldowns = pgTable('password_reset_cooldowns', {
  email: text('email').primaryKey(),
  lastRequestedAt: timestamp('last_requested_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Applied Schema Migrations marker table (Phase 11B.1.1: Idempotent one-time security migrations)
export const schemaMigrations = pgTable('schema_migrations', {
  name: text('name').primaryKey(),
  appliedAt: timestamp('applied_at', { withTimezone: true }).defaultNow().notNull(),
});

// ============================================================================
// PHASE 12A: INSURANCE MANAGEMENT MODULE TABLES
// ============================================================================

/**
 * Insurance Policies table
 *
 * STATUS ARCHITECTURE:
 * - `status` stores ONLY manual/administrative lifecycle state ('ACTIVE' | 'LAPSED' | 'CANCELLED' | 'ARCHIVED').
 * - Computed `effectiveStatus` (including date-derived 'EXPIRED') is evaluated dynamically against `end_date`
 *   and never silently overwrites stored manual status.
 * - `current_term_id` uses a TypeScript-safe UUID declaration here; its composite foreign key
 *   `(current_term_id, id, user_id) -> insurance_policy_terms(id, policy_id, user_id) ON DELETE RESTRICT`
 *   is enforced in PostgreSQL via `backend/src/db/migrate.ts`.
 */
export const insurancePolicies = pgTable(
  'insurance_policies',
  {
    id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }).notNull(),
    policyName: text('policy_name').notNull(),
    provider: text('provider').notNull(),
    policyNumber: text('policy_number').notNull(),
    policyType: text('policy_type').notNull(), // 'HEALTH' | 'LIFE' | 'TERM' | 'VEHICLE' | 'HOME' | 'OTHER'
    insuredMembers: text('insured_members'),
    sumInsured: numeric('sum_insured', { precision: 18, scale: 2 }).default('0.00').notNull(),
    premiumAmount: numeric('premium_amount', { precision: 18, scale: 2 }).notNull(),
    premiumFrequency: text('premium_frequency').notNull(), // 'MONTHLY' | 'QUARTERLY' | 'HALF_YEARLY' | 'ANNUAL' | 'SINGLE'
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    renewalDate: date('renewal_date').notNull(),
    nomineeName: text('nominee_name'),
    nomineeRelation: text('nominee_relation'),
    nomineeContact: text('nominee_contact'),
    notes: text('notes'),
    status: text('status').default('ACTIVE').notNull(), // Stored manual status: 'ACTIVE' | 'LAPSED' | 'CANCELLED' | 'ARCHIVED'
    archivedFromStatus: text('archived_from_status'), // Prior manual status preserved across archive/restore
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    isActive: boolean('is_active').default(true).notNull(),
    currentTermId: uuid('current_term_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [unique('uq_ins_policies_id_user').on(table.id, table.userId)]
);

// Insurance Policy Terms table (Preserves every historical & active policy coverage period)
export const insurancePolicyTerms = pgTable(
  'insurance_policy_terms',
  {
    id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
    userId: uuid('user_id').notNull(),
    policyId: uuid('policy_id').notNull(),
    termNumber: integer('term_number').notNull(),
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    renewalDate: date('renewal_date').notNull(),
    sumInsured: numeric('sum_insured', { precision: 18, scale: 2 }).default('0.00').notNull(),
    premiumAmount: numeric('premium_amount', { precision: 18, scale: 2 }).notNull(),
    premiumFrequency: text('premium_frequency').notNull(), // 'MONTHLY' | 'QUARTERLY' | 'HALF_YEARLY' | 'ANNUAL' | 'SINGLE'
    termStatus: text('term_status').default('ACTIVE').notNull(), // 'ACTIVE' | 'RENEWED' | 'EXPIRED' | 'CANCELLED'
    idempotencyKey: text('idempotency_key'),
    requestFingerprint: text('request_fingerprint'),
    renewedAt: timestamp('renewed_at', { withTimezone: true }),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: 'fk_ins_terms_policy_user',
      columns: [table.policyId, table.userId],
      foreignColumns: [insurancePolicies.id, insurancePolicies.userId],
    }).onDelete('restrict'),
    unique('uq_ins_terms_id_policy_user').on(table.id, table.policyId, table.userId),
    unique('uq_ins_policy_terms_policy_num').on(table.policyId, table.termNumber),
  ]
);

// Insurance Policy Term Amendments table (Immutable audit log for explicit current-term amendments)
export const insurancePolicyTermAmendments = pgTable(
  'insurance_policy_term_amendments',
  {
    id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
    userId: uuid('user_id').notNull(),
    policyId: uuid('policy_id').notNull(),
    policyTermId: uuid('policy_term_id').notNull(),
    reason: text('reason').notNull(),
    previousValues: text('previous_values').notNull(),
    newValues: text('new_values').notNull(),
    amendedAt: timestamp('amended_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: 'fk_ins_amendments_term_policy_user',
      columns: [table.policyTermId, table.policyId, table.userId],
      foreignColumns: [
        insurancePolicyTerms.id,
        insurancePolicyTerms.policyId,
        insurancePolicyTerms.userId,
      ],
    }).onDelete('restrict'),
  ]
);

// Insurance Premium Payments table (Immutable historical premium payment ledger)
export const insurancePremiumPayments = pgTable(
  'insurance_premium_payments',
  {
    id: uuid('id').default(sql`gen_random_uuid()`).primaryKey(),
    userId: uuid('user_id').notNull(),
    policyId: uuid('policy_id').notNull(),
    policyTermId: uuid('policy_term_id').notNull(),
    paymentDate: date('payment_date').notNull(),
    amountPaid: numeric('amount_paid', { precision: 18, scale: 2 }).notNull(),
    paymentMethod: text('payment_method').notNull(), // 'UPI' | 'NET_BANKING' | 'CREDIT_CARD' | 'DEBIT_CARD' | 'AUTO_DEBIT' | 'BANK_TRANSFER' | 'CHEQUE' | 'CASH' | 'OTHER'
    referenceNumber: text('reference_number'),
    idempotencyKey: text('idempotency_key'),
    requestFingerprint: text('request_fingerprint'),
    billingPeriodStart: date('billing_period_start'),
    billingPeriodEnd: date('billing_period_end'),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: 'fk_ins_payments_policy_user',
      columns: [table.policyId, table.userId],
      foreignColumns: [insurancePolicies.id, insurancePolicies.userId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'fk_ins_payments_term_policy_user',
      columns: [table.policyTermId, table.policyId, table.userId],
      foreignColumns: [
        insurancePolicyTerms.id,
        insurancePolicyTerms.policyId,
        insurancePolicyTerms.userId,
      ],
    }).onDelete('restrict'),
  ]
);


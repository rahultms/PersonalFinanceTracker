import { z } from 'zod';
import Decimal from 'decimal.js';

export const isDecimalString = (val: unknown): boolean => {
  if (typeof val !== 'string' && typeof val !== 'number') return false;
  const str = String(val).trim();
  if (!str) return false;
  try {
    const d = new Decimal(str);
    return d.isFinite();
  } catch {
    return false;
  }
};

export const isNonNegativeDecimalString = (val: unknown): boolean => {
  if (typeof val !== 'string' && typeof val !== 'number') return false;
  const str = String(val).trim();
  if (!str) return false;
  try {
    const d = new Decimal(str);
    return d.isFinite() && d.greaterThanOrEqualTo(0);
  } catch {
    return false;
  }
};

const decimalString = (name: string) =>
  z
    .string()
    .refine(isNonNegativeDecimalString, {
      message: `${name} must be a valid non-negative number`,
    });

export const quantityString = (fieldName = 'Quantity') =>
  z
    .string()
    .min(1, `${fieldName} is required`)
    .refine(isNonNegativeDecimalString, {
      message: `${fieldName} must be a valid non-negative number`,
    });

// ============================================================================
// AUTH SCHEMAS
// ============================================================================
export const registerSchema = z.object({
  email: z.string().trim().email('Invalid email address').max(255),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128, 'Password must be at most 128 characters'),
  name: z.string().trim().min(1, 'Name is required').max(100),
  currency: z.string().trim().min(3).max(5).default('INR'),
  timezone: z.string().trim().min(1).max(64).optional(),
});

export const loginSchema = z.object({
  email: z.string().trim().email('Invalid email address').max(255),
  password: z.string().min(1, 'Password is required').max(128),
});

export const updateProfileSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  currency: z.string().trim().min(3).max(5).optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
  monthlyIncome: z.string().optional().nullable(),
  emergencyFundTarget: z.string().optional().nullable(),
  budgetThresholdAlert: z.number().min(0).max(100).optional(),
  theme: z.string().optional(),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required').max(128),
  newPassword: z
    .string()
    .min(8, 'New password must be at least 8 characters')
    .max(128, 'New password must be at most 128 characters'),
});

export const passwordResetRequestSchema = z.object({
  email: z.string().trim().email('Invalid email address').max(255),
});

export const passwordResetVerifyOtpSchema = z.object({
  email: z.string().trim().email('Invalid email address').max(255),
  otp: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Verification code must be a 6-digit number'),
});

export const passwordResetConfirmSchema = z.object({
  email: z.string().trim().email('Invalid email address').max(255),
  resetToken: z.string().trim().min(32, 'Invalid reset token').max(256),
  newPassword: z
    .string()
    .min(8, 'New password must be at least 8 characters')
    .max(128, 'New password must be at most 128 characters'),
});

// ============================================================================
// ACCOUNT SCHEMAS (CURRENT BALANCE IS READ-ONLY & EXCLUDED)
// ============================================================================
export const accountSchema = z.object({
  name: z.string().min(1, 'Account name is required').max(100),
  type: z.enum(['BANK', 'CASH', 'CREDIT_CARD', 'INVESTMENT', 'LOAN', 'OTHER']),
  openingBalance: decimalString('Opening balance').default('0.00'),
  currency: z.string().min(3).max(5).default('INR'),
  color: z.string().max(20).optional().nullable(),
  icon: z.string().max(50).optional().nullable(),
  notes: z.string().max(1000).optional().nullable(),
  creditLimit: z.string().optional().nullable(),
  isArchived: z.boolean().default(false),
  isActive: z.boolean().default(true),
});

export const updateAccountSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  type: z.enum(['BANK', 'CASH', 'CREDIT_CARD', 'INVESTMENT', 'LOAN', 'OTHER']).optional(),
  openingBalance: decimalString('Opening balance').optional(),
  currency: z.string().min(3).max(5).optional(),
  color: z.string().max(20).optional().nullable(),
  icon: z.string().max(50).optional().nullable(),
  notes: z.string().max(1000).optional().nullable(),
  creditLimit: z.string().optional().nullable(),
  isArchived: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

// ============================================================================
// CATEGORY SCHEMAS
// ============================================================================
export const categorySchema = z.object({
  name: z.string().min(1, 'Category name is required').max(100),
  type: z.enum(['INCOME', 'EXPENSE']),
  color: z.string().max(20).optional().nullable(),
  icon: z.string().max(50).optional().nullable(),
  budgetLimit: z.string().optional().nullable(),
  parentId: z.string().uuid().optional().nullable(),
});

export const updateCategorySchema = categorySchema.partial().extend({
  isActive: z.boolean().optional(),
});

// ============================================================================
// TRANSACTION SCHEMAS
// ============================================================================
export const transactionSchema = z.object({
  accountId: z.string().uuid('Invalid account ID'),
  destinationAccountId: z.string().uuid('Invalid destination account ID').optional().nullable(),
  categoryId: z.string().uuid('Invalid category ID').optional().nullable(),
  amount: decimalString('Amount'),
  type: z.enum(['INCOME', 'EXPENSE', 'TRANSFER']),
  transactionDate: z.string().min(1, 'Transaction date is required'),
  description: z.string().min(1, 'Description is required').max(255),
  notes: z.string().max(1000).optional().nullable(),
  isRecurring: z.boolean().default(false),
  tags: z.array(z.string()).optional().nullable(),
});

export const updateTransactionSchema = transactionSchema.partial();

// ============================================================================
// ASSETS & LIABILITIES SCHEMAS
// ============================================================================
export const assetSchema = z.object({
  name: z.string().min(1, 'Asset name is required').max(100),
  assetType: z.enum(['PROPERTY', 'VEHICLE', 'GOLD', 'ELECTRONICS', 'OTHER']),
  purchaseValue: decimalString('Purchase value'),
  currentValue: decimalString('Current value'),
  purchaseDate: z.string().min(1, 'Purchase date is required'),
  notes: z.string().max(1000).optional().nullable(),
  isActive: z.boolean().default(true),
});

export const updateAssetSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  assetType: z.enum(['PROPERTY', 'VEHICLE', 'GOLD', 'ELECTRONICS', 'OTHER']).optional(),
  purchaseValue: decimalString('Purchase value').optional(),
  currentValue: decimalString('Current value').optional(),
  purchaseDate: z.string().optional(),
  notes: z.string().max(1000).optional().nullable(),
  isActive: z.boolean().optional(),
});

export const liabilitySchema = z
  .object({
    name: z.string().min(1, 'Liability / loan name is required').max(100),
    type: z.string().superRefine((val, ctx) => {
      if (val === 'CREDIT_CARD') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Credit cards are tracked as accounts and cannot be added as separate liabilities.',
        });
        return;
      }
      if (!['HOME_LOAN', 'CAR_LOAN', 'PERSONAL_LOAN', 'OTHER'].includes(val)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Invalid liability type. Must be HOME_LOAN, CAR_LOAN, PERSONAL_LOAN, or OTHER.',
        });
      }
    }),
    principalAmount: decimalString('Principal amount'),
    outstandingAmount: decimalString('Outstanding amount'),
    interestRate: z
      .string()
      .refine((val) => val === '' || (!isNaN(Number(val)) && Number(val) >= 0 && Number(val) <= 100), {
        message: 'Interest rate must be a valid percentage between 0 and 100',
      })
      .optional(),
    emiAmount: z
      .string()
      .refine((val) => val === '' || (!isNaN(Number(val)) && Number(val) >= 0), {
        message: 'EMI amount must be a non-negative number',
      })
      .optional()
      .nullable(),
    startDate: z.string().optional().nullable(),
    endDate: z.string().optional().nullable(),
    notes: z.string().max(1000).optional().nullable(),
    isActive: z.boolean().default(true),
  })
  .refine(
    (data) => {
      if (data.startDate && data.endDate) {
        return new Date(data.endDate) >= new Date(data.startDate);
      }
      return true;
    },
    {
      message: 'End date must not be before start date',
      path: ['endDate'],
    }
  );

export const updateLiabilitySchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    type: z.enum(['HOME_LOAN', 'CAR_LOAN', 'PERSONAL_LOAN', 'CREDIT_CARD', 'OTHER']).optional(),
    principalAmount: decimalString('Principal amount').optional(),
    outstandingAmount: decimalString('Outstanding amount').optional(),
    interestRate: z
      .string()
      .refine((val) => val === undefined || (!isNaN(Number(val)) && Number(val) >= 0 && Number(val) <= 100), {
        message: 'Interest rate must be a valid percentage between 0 and 100',
      })
      .optional(),
    emiAmount: z
      .string()
      .refine((val) => val === '' || val === null || (!isNaN(Number(val)) && Number(val) >= 0), {
        message: 'EMI amount must be a non-negative number',
      })
      .optional()
      .nullable(),
    startDate: z.string().optional().nullable(),
    endDate: z.string().optional().nullable(),
    notes: z.string().max(1000).optional().nullable(),
    isActive: z.boolean().optional(),
  })
  .refine(
    (data) => {
      if (data.startDate && data.endDate) {
        return new Date(data.endDate) >= new Date(data.startDate);
      }
      return true;
    },
    {
      message: 'End date must not be before start date',
      path: ['endDate'],
    }
  );

// ============================================================================
// PHASE 2A & 2B: INVESTMENT VALIDATION SCHEMAS
// ============================================================================

// 1. Investment Account Schema
export const investmentAccountSchema = z.object({
  name: z.string().min(1, 'Investment account name is required').max(100),
  platform: z.string().max(100).optional().nullable(),
  accountType: z.enum(['BROKER', 'MUTUAL_FUND_PLATFORM', 'BANK', 'OTHER']),
  accountIdentifier: z.string().max(100).optional().nullable(),
  currency: z.string().min(3).max(5).default('INR'),
  isActive: z.boolean().default(true),
});

export const updateInvestmentAccountSchema = investmentAccountSchema.partial();

// 2. Investment Instrument Schema
export const investmentInstrumentSchema = z
  .object({
    name: z.string().min(1, 'Instrument name is required').max(150),
    instrumentType: z.enum([
      'STOCK',
      'MUTUAL_FUND',
      'ETF',
      'GOLD',
      'SGB',
      'FD',
      'RD',
      'BOND',
      'OTHER',
    ]),
    symbol: z.string().max(50).optional().nullable(),
    isin: z.string().max(50).optional().nullable(),
    exchange: z.string().max(50).optional().nullable(),
    currency: z.string().min(3).max(5).default('INR'),
    assetClass: z.string().max(50).optional().nullable(),
    category: z.string().max(50).optional().nullable(),
    metadata: z.union([z.string(), z.record(z.string(), z.any())]).optional().nullable(),
    isActive: z.boolean().default(true),
  })
  .refine(
    (data) => {
      if (data.isin && data.isin.trim().length > 0) {
        const normalized = data.isin.trim().toUpperCase();
        return /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(normalized);
      }
      return true;
    },
    {
      message: 'ISIN must be a valid 12-character alphanumeric code (e.g. INE002A01018)',
      path: ['isin'],
    }
  );

export function validateCalendarDate(dateStr: string): Date {
  if (typeof dateStr !== 'string' || !dateStr) {
    throw new Error('Effective date is required and cannot be empty.');
  }

  // Reject leading/trailing whitespace
  if (dateStr !== dateStr.trim()) {
    throw new Error(`Malformed effective date '${dateStr}'. Expected strict YYYY-MM-DD format without leading or trailing whitespace.`);
  }

  // Strictly enforce YYYY-MM-DD format (reject timestamps like 2026-11-03T10:30:00Z and non-standard formats)
  const dateRegex = /^(\d{4})-(\d{2})-(\d{2})$/;
  const match = dateStr.match(dateRegex);
  if (!match) {
    throw new Error(`Malformed effective date '${dateStr}'. Expected strict YYYY-MM-DD format (timestamps and non-date formats are not permitted).`);
  }
  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const day = parseInt(match[3], 10);

  if (month < 1 || month > 12) {
    throw new Error(`Invalid calendar date: Month ${month} is out of range (1-12).`);
  }
  if (day < 1 || day > 31) {
    throw new Error(`Invalid calendar date: Day ${day} is out of range (1-31).`);
  }

  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
    throw new Error(`Invalid calendar date: '${dateStr}' does not exist on the calendar (e.g. check month length or leap year).`);
  }

  if (year < 1970 || year > 2100) {
    throw new Error(`Effective date year ${year} is outside valid range (1970-2100).`);
  }

  return d;
}

/**
 * Returns strict YYYY-MM-DD business date in Asia/Kolkata timezone.
 * Deterministic and independent of server local timezone.
 */
export function getIndiaBusinessDateString(d: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);

  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  return `${year}-${month}-${day}`;
}

export function getBusinessDateString(d: Date = new Date()): string {
  return getIndiaBusinessDateString(d);
}

export function getCalendarDateString(dateInput: string | Date): string {
  if (typeof dateInput === 'string') {
    validateCalendarDate(dateInput);
    return dateInput.trim();
  }
  return getBusinessDateString(dateInput);
}

export function isFutureEffectiveDate(dateStr: string, referenceDate: Date = new Date()): boolean {
  const effectiveDateStr = getCalendarDateString(dateStr);
  const todayIndiaStr = getBusinessDateString(referenceDate);
  return effectiveDateStr > todayIndiaStr;
}

export const updateInvestmentInstrumentSchema = z
  .object({
    name: z.string().min(1).max(150).optional(),
    instrumentType: z
      .enum([
        'STOCK',
        'MUTUAL_FUND',
        'ETF',
        'GOLD',
        'SGB',
        'FD',
        'RD',
        'BOND',
        'OTHER',
      ])
      .optional(),
    symbol: z.string().max(50).optional().nullable(),
    isin: z.string().max(50).optional().nullable(),
    exchange: z.string().max(50).optional().nullable(),
    currency: z.string().min(3).max(5).optional(),
    assetClass: z.string().max(50).optional().nullable(),
    category: z.string().max(50).optional().nullable(),
    metadata: z.union([z.string(), z.record(z.string(), z.any())]).optional().nullable(),
    isActive: z.boolean().optional(),
    effectiveDate: z.string().optional().nullable(),
    changeReason: z.string().max(500).optional().nullable(),
  })
  .refine(
    (data) => {
      if (data.isin && data.isin.trim().length > 0) {
        const normalized = data.isin.trim().toUpperCase();
        return /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(normalized);
      }
      return true;
    },
    {
      message: 'ISIN must be a valid 12-character alphanumeric code (e.g. INE002A01018)',
      path: ['isin'],
    }
  )
  .refine(
    (data) => {
      if (data.effectiveDate && data.effectiveDate.trim()) {
        try {
          return !isFutureEffectiveDate(data.effectiveDate);
        } catch {
          return false;
        }
      }
      return true;
    },
    {
      message: 'Effective date cannot be later than the current business date. Future effective dates are not permitted.',
      path: ['effectiveDate'],
    }
  );

// Phase 10.4: Symbol / ISIN Change Schema
export const changeIdentifierSchema = z
  .object({
    identifierType: z.enum(['SYMBOL', 'ISIN']),
    newValue: z.string().min(1, 'New identifier value is required').max(50),
    effectiveDate: z.string().min(1, 'Effective date is required'),
    changeReason: z.string().max(500).optional().nullable(),
  })
  .refine(
    (data) => {
      try {
        validateCalendarDate(data.effectiveDate);
        return true;
      } catch {
        return false;
      }
    },
    {
      message: 'Effective date must be a valid calendar date in YYYY-MM-DD format (e.g. 2025-01-15)',
      path: ['effectiveDate'],
    }
  )
  .refine(
    (data) => {
      try {
        return !isFutureEffectiveDate(data.effectiveDate);
      } catch {
        return false;
      }
    },
    {
      message: 'Effective date cannot be later than the current business date. Future effective dates are not permitted.',
      path: ['effectiveDate'],
    }
  )
  .refine(
    (data) => {
      if (data.identifierType === 'ISIN') {
        const normalized = data.newValue.trim().toUpperCase();
        return /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(normalized);
      }
      return true;
    },
    {
      message: 'ISIN must be a valid 12-character alphanumeric code (e.g. INE002A01018)',
      path: ['newValue'],
    }
  );

// 2b. Market Price Schema (PHASE 2C)
export const recordMarketPriceSchema = z.object({
  price: decimalString('Price'),
  currency: z.string().min(3).max(5).default('INR'),
  priceTimestamp: z.string().optional().nullable(),
  source: z
    .enum(['MANUAL', 'NSE', 'BSE', 'MUTUAL_FUND_PROVIDER', 'BROKER', 'OTHER'])
    .default('MANUAL'),
});

// 3. Investment Holding Schema
export const investmentHoldingSchema = z.object({
  investmentAccountId: z.string().uuid('Invalid investment account ID'),
  instrumentId: z.string().uuid('Invalid instrument ID'),
  quantity: quantityString('Holding quantity'),
  averageCost: decimalString('Average cost basis'),
  investedAmount: decimalString('Invested amount'),
  currentPrice: decimalString('Current unit price'),
  currentValue: decimalString('Current total value'),
  currency: z.string().min(3).max(5).default('INR'),
  isActive: z.boolean().default(true),
});

export const updateInvestmentHoldingSchema = investmentHoldingSchema.partial();

// 4. Investment Transaction Schema
export const investmentTransactionSchema = z
  .object({
    investmentAccountId: z.string().uuid('Invalid investment account ID'),
    instrumentId: z.string().uuid('Invalid instrument ID').optional().nullable(),
    holdingId: z.string().uuid('Invalid holding ID').optional().nullable(),
    sourceAccountId: z.string().uuid('Invalid source account ID').optional().nullable(),
    transactionType: z.enum([
      'BUY',
      'SELL',
      'DIVIDEND',
      'INTEREST',
      'FEE',
      'BONUS',
      'SPLIT',
      'RIGHTS_ISSUE',
      'RIGHTS_SUBSCRIPTION',
      'OTHER',
    ]),
    transactionDate: z.string().min(1, 'Transaction date is required'),
    quantity: z.string().default('0').refine(isNonNegativeDecimalString, {
      message: 'Quantity must be a valid non-negative number',
    }),
    price: z.string().default('0.00').refine(isNonNegativeDecimalString, {
      message: 'Unit price must be a valid non-negative number',
    }),
    grossAmount: z.string().optional().nullable(),
    fees: z.string().default('0.00').refine(isNonNegativeDecimalString, {
      message: 'Fees must be a valid non-negative number',
    }),
    taxes: z.string().default('0.00').refine(isNonNegativeDecimalString, {
      message: 'Taxes must be a valid non-negative number',
    }),
    netAmount: z.string().optional().nullable(),
    notes: z.string().max(1000).optional().nullable(),
  })
  .refine(
    (data) => {
      // Validate that BUY and SELL require positive quantity and price
      if (data.transactionType === 'BUY' || data.transactionType === 'SELL') {
        try {
          const q = new Decimal(data.quantity || '0');
          const p = new Decimal(data.price || '0');
          return q.greaterThan(0) && p.greaterThanOrEqualTo(0);
        } catch {
          return false;
        }
      }
      return true;
    },
    {
      message: 'BUY and SELL transactions require quantity greater than 0',
      path: ['quantity'],
    }
  );

// 5. SIP Plan Schema
const sipPlanBaseSchema = z.object({
  investmentAccountId: z.string().uuid('Invalid investment account ID'),
  instrumentId: z.string().uuid('Invalid instrument ID'),
  sourceAccountId: z.string().uuid('Source bank account ID is required'),
  amount: decimalString('SIP recurring amount').refine(
    (val) => {
      try {
        const d = new Decimal(val);
        return d.isFinite() && d.greaterThan(0);
      } catch {
        return false;
      }
    },
    {
      message: 'SIP amount must be greater than zero',
    }
  ),
  frequency: z.enum(['MONTHLY', 'QUARTERLY']),
  startDate: z.string().min(1, 'Start date is required'),
  nextDueDate: z.string().optional().nullable(),
  endDate: z.string().optional().nullable(),
  status: z.enum(['ACTIVE', 'PAUSED', 'COMPLETED', 'CANCELLED']).default('ACTIVE'),
  dayOfMonth: z.number().int().min(1).max(31).optional().nullable(),
  notes: z.string().max(1000).optional().nullable(),
});

export const sipPlanSchema = sipPlanBaseSchema.refine(
  (data) => {
    if (data.startDate && data.endDate) {
      return new Date(data.endDate) >= new Date(data.startDate);
    }
    return true;
  },
  {
    message: 'SIP End date must not be before start date',
    path: ['endDate'],
  }
);

export const updateSipPlanSchema = sipPlanBaseSchema.partial();

// 5b. SIP Execution Schema (PHASE 2E.3)
export const executeSipSchema = z.object({
  executionDate: z.string().optional().nullable(),
});

// ============================================================================
// 6. INVESTMENT GOALS SCHEMAS
// ============================================================================
export const investmentGoalTypes = [
  'EDUCATION',
  'HOME',
  'RETIREMENT',
  'VEHICLE',
  'EMERGENCY_FUND',
  'TRAVEL',
  'CUSTOM',
] as const;

export const investmentGoalStatuses = [
  'ACTIVE',
  'COMPLETED',
  'PAUSED',
  'ARCHIVED',
] as const;

export const investmentGoalPriorities = ['HIGH', 'MEDIUM', 'LOW'] as const;

const isDateValid = (val: string): boolean => {
  if (!val || typeof val !== 'string') return false;
  const d = new Date(val);
  return !isNaN(d.getTime());
};

const isTargetDateNotPast = (val: string): boolean => {
  const d = new Date(val);
  if (isNaN(d.getTime())) return false;
  const now = new Date();
  const todayFloor = Math.min(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  );
  return d.getTime() >= todayFloor;
};

export const investmentGoalSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Goal name is required')
    .max(100, 'Goal name must be 100 characters or fewer'),
  goalType: z.enum(investmentGoalTypes),
  targetAmount: z
    .string()
    .min(1, 'Target amount is required')
    .refine(
      (val) => {
        try {
          const d = new Decimal(val);
          return d.isFinite() && d.greaterThan(0);
        } catch {
          return false;
        }
      },
      { message: 'Target amount must be a valid number greater than 0' }
    ),
  targetDate: z
    .string()
    .min(1, 'Target date is required')
    .refine(isDateValid, { message: 'Target date must be a valid date' })
    .refine(isTargetDateNotPast, { message: 'Target date cannot be in the past' }),
  currentAmount: z
    .string()
    .optional()
    .nullable()
    .refine(
      (val) => {
        if (val === undefined || val === null || val === '') return true;
        try {
          const d = new Decimal(val);
          return d.isFinite() && d.greaterThanOrEqualTo(0);
        } catch {
          return false;
        }
      },
      { message: 'Current amount must be a valid non-negative number' }
    ),
  initialAmount: z
    .string()
    .optional()
    .nullable()
    .refine(
      (val) => {
        if (val === undefined || val === null || val === '') return true;
        try {
          const d = new Decimal(val);
          return d.isFinite() && d.greaterThanOrEqualTo(0);
        } catch {
          return false;
        }
      },
      { message: 'Initial amount must be a valid non-negative number' }
    ),
  linkedAccountId: z.string().uuid('Invalid linked account ID').optional().nullable(),
  description: z
    .string()
    .trim()
    .max(1000, 'Description must be 1000 characters or fewer')
    .optional()
    .nullable(),
  status: z.enum(investmentGoalStatuses).default('ACTIVE'),
  priority: z.enum(investmentGoalPriorities).optional().nullable(),
});

export const updateInvestmentGoalSchema = z.object({
  name: z.string().trim().min(1, 'Goal name cannot be empty').max(100).optional(),
  goalType: z.enum(investmentGoalTypes).optional(),
  targetAmount: z
    .string()
    .refine(
      (val) => {
        try {
          const d = new Decimal(val);
          return d.isFinite() && d.greaterThan(0);
        } catch {
          return false;
        }
      },
      { message: 'Target amount must be a valid number greater than 0' }
    )
    .optional(),
  targetDate: z
    .string()
    .refine(isDateValid, { message: 'Target date must be a valid date' })
    .refine(isTargetDateNotPast, { message: 'Target date cannot be in the past' })
    .optional(),
  currentAmount: z
    .string()
    .refine(
      (val) => {
        try {
          const d = new Decimal(val);
          return d.isFinite() && d.greaterThanOrEqualTo(0);
        } catch {
          return false;
        }
      },
      { message: 'Current amount must be a valid non-negative number' }
    )
    .optional(),
  initialAmount: z
    .string()
    .refine(
      (val) => {
        try {
          const d = new Decimal(val);
          return d.isFinite() && d.greaterThanOrEqualTo(0);
        } catch {
          return false;
        }
      },
      { message: 'Initial amount must be a valid non-negative number' }
    )
    .optional(),
  linkedAccountId: z.string().uuid('Invalid linked account ID').optional().nullable(),
  description: z.string().trim().max(1000).optional().nullable(),
  status: z.enum(investmentGoalStatuses).optional(),
  priority: z.enum(investmentGoalPriorities).optional().nullable(),
});

export const contributeGoalSchema = z.object({
  amount: z
    .string()
    .min(1, 'Amount is required')
    .refine(
      (val) => {
        try {
          const d = new Decimal(val);
          return d.isFinite() && d.greaterThan(0);
        } catch {
          return false;
        }
      },
      { message: 'Amount must be a valid number greater than 0' }
    ),
  mode: z.enum(['ADD', 'SET']).default('ADD'),
});


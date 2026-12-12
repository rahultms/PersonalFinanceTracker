import { z } from 'zod';
import Decimal from 'decimal.js';
import { VALID_PRICE_SOURCES } from './instrument-utils.ts';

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

export const isPositiveDecimalString = (val: unknown): boolean => {
  if (typeof val !== 'string' && typeof val !== 'number') return false;
  const str = String(val).trim();
  if (!str) return false;
  try {
    const d = new Decimal(str);
    return d.isFinite() && d.greaterThan(0);
  } catch {
    return false;
  }
};

const decimalString = (name: string) =>
  z
    .string()
    .trim()
    .refine(isNonNegativeDecimalString, {
      message: `${name} must be a valid non-negative number`,
    });

const STRICT_MONETARY_AMOUNT_REGEX = /^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/;

export const isPositiveMonetaryAmountString = (val: unknown): boolean => {
  if (typeof val !== 'string' && typeof val !== 'number') return false;
  const str = String(val).trim();
  if (!str || !STRICT_MONETARY_AMOUNT_REGEX.test(str)) return false;
  try {
    const d = new Decimal(str);
    return (
      d.isFinite() &&
      d.greaterThan(0) &&
      d.decimalPlaces() <= 2 &&
      new Decimal(d.toFixed(2)).greaterThan(0)
    );
  } catch {
    return false;
  }
};

const positiveDecimalString = (name: string) =>
  z
    .string()
    .trim()
    .refine(isPositiveDecimalString, {
      message: `${name} must be a valid number greater than zero`,
    });

const positiveMonetaryAmountString = (name: string) =>
  z
    .string()
    .trim()
    .refine(isPositiveMonetaryAmountString, {
      message: `${name} must be a valid number greater than zero with at most 2 decimal places`,
    });

const signedDecimalString = (name: string) =>
  z
    .string()
    .trim()
    .refine(isDecimalString, {
      message: `${name} must be a valid number`,
    });

const validDateString = (name: string) =>
  z
    .string()
    .trim()
    .min(1, `${name} must be a valid date`)
    .refine((val) => !isNaN(Date.parse(val)), {
      message: `${name} must be a valid date`,
    });

const isPercentageDecimalString = (val: string): boolean => {
  const trimmed = val.trim();
  if (!trimmed || !isDecimalString(trimmed)) return false;
  const d = new Decimal(trimmed);
  return d.greaterThanOrEqualTo(0) && d.lessThanOrEqualTo(100);
};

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
const accountTypeEnum = z.enum([
  'BANK',
  'CASH',
  'CREDIT_CARD',
  'WALLET',
  'INVESTMENT',
  'LOAN',
  'OTHER',
]);

export const accountSchema = z
  .object({
    name: z.string().min(1, 'Account name is required').max(100),
    type: accountTypeEnum,
    institution: z.string().trim().max(120, 'Institution must be at most 120 characters').optional().nullable(),
    openingBalance: signedDecimalString('Opening balance').default('0.00'),
    currency: z.string().min(3).max(5).default('INR'),
    color: z.string().max(20).optional().nullable(),
    icon: z.string().max(50).optional().nullable(),
    notes: z.string().max(1000).optional().nullable(),
    creditLimit: z.string().optional().nullable(),
    isArchived: z.boolean().default(false),
    isActive: z.boolean().default(true),
  })
  .superRefine((data, ctx) => {
    if (data.type !== 'CREDIT_CARD' && new Decimal(data.openingBalance).lessThan(0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['openingBalance'],
        message: 'Opening balance must be a valid non-negative number for non-credit-card accounts',
      });
    }
  });

export const updateAccountSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    type: accountTypeEnum.optional(),
    institution: z.string().trim().max(120, 'Institution must be at most 120 characters').optional().nullable(),
    openingBalance: signedDecimalString('Opening balance').optional(),
    currency: z.string().min(3).max(5).optional(),
    color: z.string().max(20).optional().nullable(),
    icon: z.string().max(50).optional().nullable(),
    notes: z.string().max(1000).optional().nullable(),
    creditLimit: z.string().optional().nullable(),
    isArchived: z.boolean().optional(),
    isActive: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    if (
      data.openingBalance !== undefined &&
      data.type !== undefined &&
      data.type !== 'CREDIT_CARD' &&
      new Decimal(data.openingBalance).lessThan(0)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['openingBalance'],
        message: 'Opening balance must be a valid non-negative number for non-credit-card accounts',
      });
    }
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
const transactionBaseSchema = z.object({
  accountId: z.string().uuid('Invalid account ID'),
  destinationAccountId: z.string().uuid('Invalid destination account ID').optional().nullable(),
  categoryId: z.string().uuid('Invalid category ID').optional().nullable(),
  amount: positiveMonetaryAmountString('Amount'),
  type: z.enum(['INCOME', 'EXPENSE', 'TRANSFER']),
  transactionDate: validDateString('Transaction date'),
  description: z.string().trim().min(1, 'Description is required').max(255),
  notes: z.string().max(1000).optional().nullable(),
  isRecurring: z.boolean().default(false),
  tags: z.array(z.string()).optional().nullable(),
});

export const transactionSchema = transactionBaseSchema.superRefine((data, ctx) => {
  if (data.type === 'TRANSFER') {
    if (!data.destinationAccountId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['destinationAccountId'],
        message: 'Destination account is required for transfers',
      });
    } else if (data.destinationAccountId === data.accountId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['destinationAccountId'],
        message: 'Source and destination accounts must be different',
      });
    }
    if (data.categoryId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['categoryId'],
        message: 'Transfer transactions cannot be assigned a category',
      });
    }
  }
});

export const updateTransactionSchema = transactionBaseSchema.partial().superRefine((data, ctx) => {
  if (data.type === 'TRANSFER' && data.categoryId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['categoryId'],
      message: 'Transfer transactions cannot be assigned a category',
    });
  }
});

// ============================================================================
// ASSETS & LIABILITIES SCHEMAS
// ============================================================================
export const assetSchema = z.object({
  name: z.string().min(1, 'Asset name is required').max(100),
  assetType: z.enum(['PROPERTY', 'VEHICLE', 'GOLD', 'ELECTRONICS', 'OTHER']),
  purchaseValue: decimalString('Purchase value').optional().nullable(),
  currentValue: decimalString('Current value'),
  purchaseDate: validDateString('Purchase date').optional().nullable(),
  notes: z.string().max(1000).optional().nullable(),
  isActive: z.boolean().default(true),
});

export const updateAssetSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  assetType: z.enum(['PROPERTY', 'VEHICLE', 'GOLD', 'ELECTRONICS', 'OTHER']).optional(),
  purchaseValue: decimalString('Purchase value').optional().nullable(),
  currentValue: decimalString('Current value').optional(),
  purchaseDate: validDateString('Purchase date').optional().nullable(),
  notes: z.string().max(1000).optional().nullable(),
  isActive: z.boolean().optional(),
});

const liabilityTypeSchema = z.string().superRefine((val, ctx) => {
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
});

export const liabilitySchema = z
  .object({
    name: z.string().min(1, 'Liability / loan name is required').max(100),
    type: liabilityTypeSchema,
    principalAmount: decimalString('Principal amount'),
    outstandingAmount: decimalString('Outstanding amount'),
    interestRate: z
      .string()
      .trim()
      .refine(isPercentageDecimalString, {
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
    type: liabilityTypeSchema.optional(),
    principalAmount: decimalString('Principal amount').optional(),
    outstandingAmount: decimalString('Outstanding amount').optional(),
    interestRate: z
      .string()
      .trim()
      .refine(isPercentageDecimalString, {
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

export const updateInvestmentAccountSchema = z.object({
  name: z.string().min(1, 'Investment account name is required').max(100).optional(),
  platform: z.string().max(100).optional().nullable(),
  accountType: z.enum(['BROKER', 'MUTUAL_FUND_PLATFORM', 'BANK', 'OTHER']).optional(),
  accountIdentifier: z.string().max(100).optional().nullable(),
  currency: z.string().min(3).max(5).optional(),
  isActive: z.boolean().optional(),
});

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

// 2b. Market Price Schema (PHASE 2C / Phase 13 2B.1)
export const recordMarketPriceSchema = z.object({
  price: positiveDecimalString('Price'),
  currency: z.string().trim().min(3).max(5).default('INR'),
  priceTimestamp: z
    .string()
    .trim()
    .refine((val) => !isNaN(Date.parse(val)), {
      message: 'priceTimestamp must be a valid date/timestamp',
    })
    .optional()
    .nullable(),
  source: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .pipe(z.enum(VALID_PRICE_SOURCES))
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

export const updateInvestmentHoldingSchema = investmentHoldingSchema
  .partial()
  .extend({
    currentPrice: positiveDecimalString('Current unit price').optional(),
    priceTimestamp: z
      .string()
      .trim()
      .refine((val) => !isNaN(Date.parse(val)), {
        message: 'priceTimestamp must be a valid date/timestamp',
      })
      .optional()
      .nullable(),
    source: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase())
      .pipe(z.enum(VALID_PRICE_SOURCES))
      .optional(),
  });

// 4. Investment Transaction Schema
export const VALID_INVESTMENT_TRANSACTION_TYPES = [
  'BUY',
  'SELL',
  'DIVIDEND',
  'INTEREST',
  'FEE',
  'BONUS',
  'SPLIT',
  'RIGHTS_ISSUE',
  'RIGHTS_SUBSCRIPTION',
  'MERGER',
  'DEMERGER',
  'SPIN_OFF',
  'OTHER',
] as const;

export type ValidInvestmentTransactionType =
  (typeof VALID_INVESTMENT_TRANSACTION_TYPES)[number];

const VALID_INVESTMENT_TRANSACTION_TYPE_SET = new Set<string>(
  VALID_INVESTMENT_TRANSACTION_TYPES
);

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const INVESTMENT_TX_MAX_LIMIT = 100;
export const INVESTMENT_TX_DEFAULT_LIMIT = 50;
export const INVESTMENT_TX_MAX_PAGE = 10_000_000;
export const INVESTMENT_TX_MAX_OFFSET = 1_000_000_000;
export const INVESTMENT_TX_MAX_SEARCH_LENGTH = 200;

/**
 * Normalizes and validates an investment transaction type filter value against
 * the canonical 13-type allowlist (including corporate action history types).
 * Rejects unsupported values explicitly rather than coercing them to OTHER.
 */
export function normalizeAndValidateInvestmentTransactionType(
  rawType: unknown
): ValidInvestmentTransactionType {
  if (typeof rawType !== 'string') {
    throw new Error(
      `Invalid transactionType: expected a single string value. Allowed values: ${VALID_INVESTMENT_TRANSACTION_TYPES.join(', ')}`
    );
  }
  const normalized = rawType.trim().toUpperCase();
  if (!normalized || !VALID_INVESTMENT_TRANSACTION_TYPE_SET.has(normalized)) {
    throw new Error(
      `Unsupported transactionType "${rawType}". Allowed values: ${VALID_INVESTMENT_TRANSACTION_TYPES.join(', ')}`
    );
  }
  return normalized as ValidInvestmentTransactionType;
}

function parseSingleQueryParam(raw: unknown, paramName: string): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    throw new Error(
      `Invalid ${paramName}: repeated or non-string query parameter is not allowed.`
    );
  }
  return raw;
}

function parseStrictBoundedIntegerQueryParam(
  raw: unknown,
  paramName: string,
  min: number,
  max: number
): number | undefined {
  const str = parseSingleQueryParam(raw, paramName);
  if (str === undefined) return undefined;
  const trimmed = str.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    throw new Error(
      `Invalid ${paramName}: must be an integer between ${min} and ${max}.`
    );
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(
      `Invalid ${paramName}: must be an integer between ${min} and ${max}.`
    );
  }
  return parsed;
}

export interface ParsedInvestmentTransactionListQuery {
  investmentAccountId?: string;
  instrumentId?: string;
  transactionType?: ValidInvestmentTransactionType;
  search?: string;
  limit: number;
  offset: number;
  page?: number;
}

/**
 * Validates and normalizes query parameters for GET /api/investments/transactions.
 *
 * Pagination precedence:
 * - Both `page` and `offset` are validated if supplied.
 * - When `page` is supplied, `page` takes deterministic precedence and
 *   `offset` is calculated as `(page - 1) * limit`.
 * - When `page` is omitted and `offset` is supplied, explicit `offset` is preserved.
 */
export function parseInvestmentTransactionListQuery(
  query: Record<string, unknown>
): ParsedInvestmentTransactionListQuery {
  const rawAccountId = parseSingleQueryParam(query.investmentAccountId, 'investmentAccountId');
  let investmentAccountId: string | undefined;
  if (rawAccountId !== undefined) {
    const trimmed = rawAccountId.trim();
    if (!trimmed || !UUID_REGEX.test(trimmed)) {
      throw new Error('Invalid investmentAccountId: must be a valid UUID.');
    }
    investmentAccountId = trimmed;
  }

  const rawInstrumentId = parseSingleQueryParam(query.instrumentId, 'instrumentId');
  let instrumentId: string | undefined;
  if (rawInstrumentId !== undefined) {
    const trimmed = rawInstrumentId.trim();
    if (!trimmed || !UUID_REGEX.test(trimmed)) {
      throw new Error('Invalid instrumentId: must be a valid UUID.');
    }
    instrumentId = trimmed;
  }

  let transactionType: ValidInvestmentTransactionType | undefined;
  if (query.transactionType !== undefined) {
    transactionType = normalizeAndValidateInvestmentTransactionType(query.transactionType);
  }

  const rawSearch = parseSingleQueryParam(query.search, 'search');
  let search: string | undefined;
  if (rawSearch !== undefined) {
    const trimmed = rawSearch.trim();
    if (trimmed.length > INVESTMENT_TX_MAX_SEARCH_LENGTH) {
      throw new Error(
        `Invalid search: must be at most ${INVESTMENT_TX_MAX_SEARCH_LENGTH} characters.`
      );
    }
    if (trimmed.length > 0) {
      search = trimmed;
    }
  }

  const limit =
    parseStrictBoundedIntegerQueryParam(
      query.limit,
      'limit',
      1,
      INVESTMENT_TX_MAX_LIMIT
    ) ?? INVESTMENT_TX_DEFAULT_LIMIT;

  const page = parseStrictBoundedIntegerQueryParam(
    query.page,
    'page',
    1,
    INVESTMENT_TX_MAX_PAGE
  );

  const explicitOffset = parseStrictBoundedIntegerQueryParam(
    query.offset,
    'offset',
    0,
    INVESTMENT_TX_MAX_OFFSET
  );

  const offset =
    page !== undefined ? (page - 1) * limit : (explicitOffset ?? 0);

  return {
    investmentAccountId,
    instrumentId,
    transactionType,
    search,
    limit,
    offset,
    page,
  };
}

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
  status: z.enum(['ACTIVE', 'PAUSED', 'COMPLETED', 'CANCELLED']).optional(),
  dayOfMonth: z.number().int().min(1).max(31).optional().nullable(),
  notes: z.string().max(1000).optional().nullable(),
});

export const sipPlanSchema = sipPlanBaseSchema
  .extend({
    status: z.enum(['ACTIVE', 'PAUSED', 'COMPLETED', 'CANCELLED']).default('ACTIVE'),
  })
  .refine(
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

export const updateSipPlanSchema = sipPlanBaseSchema.partial().refine(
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

// ============================================================================
// PHASE 12A: INSURANCE MANAGEMENT SCHEMAS
// ============================================================================

export const INSURANCE_POLICY_TYPES = [
  'HEALTH',
  'LIFE',
  'TERM',
  'VEHICLE',
  'HOME',
  'OTHER',
] as const;

export const INSURANCE_PREMIUM_FREQUENCIES = [
  'MONTHLY',
  'QUARTERLY',
  'HALF_YEARLY',
  'ANNUAL',
  'SINGLE',
] as const;

export const INSURANCE_STORED_STATUSES = [
  'ACTIVE',
  'LAPSED',
  'CANCELLED',
  'ARCHIVED',
] as const;

export const INSURANCE_MANUAL_EDITABLE_STATUSES = [
  'ACTIVE',
  'LAPSED',
  'CANCELLED',
] as const;

export const INSURANCE_EFFECTIVE_STATUSES = [
  'ACTIVE',
  'EXPIRED',
  'LAPSED',
  'CANCELLED',
  'ARCHIVED',
] as const;

export const INSURANCE_PAYMENT_METHODS = [
  'UPI',
  'NET_BANKING',
  'CREDIT_CARD',
  'DEBIT_CARD',
  'AUTO_DEBIT',
  'BANK_TRANSFER',
  'CHEQUE',
  'CASH',
  'OTHER',
] as const;

const isStrictIsoCalendarDate = (val: string): boolean => {
  if (typeof val !== 'string' || val !== val.trim()) return false;
  const match = val.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const day = parseInt(match[3], 10);
  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
};

const insuranceDateField = (label: string) =>
  z.string().refine(isStrictIsoCalendarDate, {
    message: `${label} must be a valid calendar date in YYYY-MM-DD format`,
  });

const positiveInsuranceMoney = (label: string) =>
  z
    .union([z.string(), z.number()])
    .transform((v) => String(v).trim())
    .refine(
      (val) => {
        if (!val) return false;
        try {
          const d = new Decimal(val);
          return d.isFinite() && d.greaterThan(0) && d.decimalPlaces() <= 2;
        } catch {
          return false;
        }
      },
      { message: `${label} must be a valid positive amount with at most 2 decimal places` }
    );

const nonNegativeInsuranceMoney = (label: string) =>
  z
    .union([z.string(), z.number()])
    .transform((v) => String(v).trim())
    .refine(
      (val) => {
        if (!val) return false;
        try {
          const d = new Decimal(val);
          return d.isFinite() && d.greaterThanOrEqualTo(0) && d.decimalPlaces() <= 2;
        } catch {
          return false;
        }
      },
      { message: `${label} must be a valid non-negative amount with at most 2 decimal places` }
    );

const optionalTrimmedText = (maxLen: number) =>
  z
    .string()
    .trim()
    .max(maxLen)
    .optional()
    .nullable()
    .transform((v) => (v && v.length > 0 ? v : null));

const optionalIdempotencyKey = z
  .string()
  .optional()
  .nullable()
  .superRefine((val, ctx) => {
    if (val === undefined || val === null) return;
    const trimmed = val.trim();
    if (trimmed.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Idempotency key cannot be empty or whitespace-only',
      });
    } else if (trimmed.length > 128) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Idempotency key must be at most 128 characters',
      });
    }
  })
  .transform((val) => (typeof val === 'string' ? val.trim() : null));

const manualPolicyStatusField = z
  .string()
  .transform((v) => v.trim().toUpperCase())
  .superRefine((val, ctx) => {
    if (val === 'EXPIRED') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'EXPIRED status is computed automatically from policy end date and cannot be set manually',
      });
      return;
    }
    if (val === 'ARCHIVED') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Use the archive endpoint to archive a policy',
      });
      return;
    }
    if (!(INSURANCE_MANUAL_EDITABLE_STATUSES as readonly string[]).includes(val)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Status must be one of: ${INSURANCE_MANUAL_EDITABLE_STATUSES.join(', ')}`,
      });
    }
  })
  .transform((val) => val as (typeof INSURANCE_MANUAL_EDITABLE_STATUSES)[number]);

export const createInsurancePolicySchema = z
  .object({
    policyName: z.string().trim().min(1, 'Policy name is required').max(150),
    provider: z.string().trim().min(1, 'Provider / insurer is required').max(150),
    policyNumber: z.string().trim().min(1, 'Policy number is required').max(100),
    policyType: z.enum(INSURANCE_POLICY_TYPES),
    insuredMembers: optionalTrimmedText(500),
    sumInsured: nonNegativeInsuranceMoney('Sum insured'),
    premiumAmount: positiveInsuranceMoney('Premium amount'),
    premiumFrequency: z.enum(INSURANCE_PREMIUM_FREQUENCIES),
    startDate: insuranceDateField('Start date'),
    endDate: insuranceDateField('End date'),
    renewalDate: insuranceDateField('Renewal date'),
    nomineeName: optionalTrimmedText(150),
    nomineeRelation: optionalTrimmedText(100),
    nomineeContact: optionalTrimmedText(100),
    notes: optionalTrimmedText(2000),
    status: manualPolicyStatusField.optional().default('ACTIVE'),
  })
  .superRefine((data, ctx) => {
    if (data.endDate < data.startDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['endDate'],
        message: 'Policy end date cannot be before start date',
      });
    }
    if (data.renewalDate < data.startDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['renewalDate'],
        message: 'Policy renewal date cannot be before start date',
      });
    }
  });

export const updateInsurancePolicySchema = z
  .object({
    policyName: z.string().trim().min(1, 'Policy name cannot be empty').max(150).optional(),
    provider: z.string().trim().min(1, 'Provider cannot be empty').max(150).optional(),
    policyNumber: z.string().trim().min(1, 'Policy number cannot be empty').max(100).optional(),
    policyType: z.enum(INSURANCE_POLICY_TYPES).optional(),
    insuredMembers: optionalTrimmedText(500),
    nomineeName: optionalTrimmedText(150),
    nomineeRelation: optionalTrimmedText(100),
    nomineeContact: optionalTrimmedText(100),
    notes: optionalTrimmedText(2000),
    status: manualPolicyStatusField.optional(),
    // Protected term fields (allowed on PATCH only when current term has 0 recorded payments)
    sumInsured: nonNegativeInsuranceMoney('Sum insured').optional(),
    premiumAmount: positiveInsuranceMoney('Premium amount').optional(),
    premiumFrequency: z.enum(INSURANCE_PREMIUM_FREQUENCIES).optional(),
    startDate: insuranceDateField('Start date').optional(),
    endDate: insuranceDateField('End date').optional(),
    renewalDate: insuranceDateField('Renewal date').optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided for update',
  });

export const amendInsurancePolicyTermSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(5, 'Amendment reason must be at least 5 characters')
      .max(500, 'Amendment reason must be at most 500 characters'),
    startDate: insuranceDateField('Start date').optional(),
    endDate: insuranceDateField('End date').optional(),
    renewalDate: insuranceDateField('Renewal date').optional(),
    sumInsured: nonNegativeInsuranceMoney('Sum insured').optional(),
    premiumAmount: positiveInsuranceMoney('Premium amount').optional(),
    premiumFrequency: z.enum(INSURANCE_PREMIUM_FREQUENCIES).optional(),
  })
  .refine(
    (data) =>
      data.startDate !== undefined ||
      data.endDate !== undefined ||
      data.renewalDate !== undefined ||
      data.sumInsured !== undefined ||
      data.premiumAmount !== undefined ||
      data.premiumFrequency !== undefined,
    {
      message: 'At least one term coverage or financial field must be provided for amendment',
    }
  );

export const renewInsurancePolicySchema = z
  .object({
    startDate: insuranceDateField('New term start date'),
    endDate: insuranceDateField('New term end date'),
    renewalDate: insuranceDateField('New term renewal date'),
    sumInsured: nonNegativeInsuranceMoney('Sum insured').optional(),
    premiumAmount: positiveInsuranceMoney('Premium amount').optional(),
    premiumFrequency: z.enum(INSURANCE_PREMIUM_FREQUENCIES).optional(),
    notes: optionalTrimmedText(2000),
    reinstateLapsed: z.boolean().optional().default(false),
    idempotencyKey: optionalIdempotencyKey,
  })
  .superRefine((data, ctx) => {
    if (data.endDate < data.startDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['endDate'],
        message: 'New term end date cannot be before start date',
      });
    }
    if (data.renewalDate < data.startDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['renewalDate'],
        message: 'New term renewal date cannot be before start date',
      });
    }
  });

export const recordInsurancePaymentSchema = z
  .object({
    paymentDate: insuranceDateField('Payment date'),
    amountPaid: positiveInsuranceMoney('Amount paid'),
    paymentMethod: z.enum(INSURANCE_PAYMENT_METHODS),
    referenceNumber: optionalTrimmedText(150),
    policyTermId: z.string().uuid('Invalid policy term ID').optional().nullable(),
    billingPeriodStart: insuranceDateField('Billing period start').optional().nullable(),
    billingPeriodEnd: insuranceDateField('Billing period end').optional().nullable(),
    notes: optionalTrimmedText(1000),
    idempotencyKey: optionalIdempotencyKey,
  })
  .superRefine((data, ctx) => {
    if (
      data.billingPeriodStart &&
      data.billingPeriodEnd &&
      data.billingPeriodEnd < data.billingPeriodStart
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['billingPeriodEnd'],
        message: 'Billing period end date cannot be before billing period start date',
      });
    }
  });

export const listInsurancePoliciesQuerySchema = z.object({
  search: z.string().trim().max(150).optional(),
  policyType: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .pipe(z.enum(INSURANCE_POLICY_TYPES))
    .optional(),
  status: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .pipe(z.enum(INSURANCE_EFFECTIVE_STATUSES))
    .optional(),
  storedStatus: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .pipe(z.enum(INSURANCE_STORED_STATUSES))
    .optional(),
  includeArchived: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  sortBy: z
    .enum(['renewalDate', 'endDate', 'premiumAmount', 'sumInsured', 'policyName', 'createdAt'])
    .optional()
    .default('renewalDate'),
  sortOrder: z
    .string()
    .trim()
    .transform((v) => v.toLowerCase())
    .pipe(z.enum(['asc', 'desc']))
    .optional()
    .default('asc'),
  page: z.coerce.number().int().min(1).max(10000).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
  renewalWindowDays: z.coerce.number().int().min(1).max(365).optional().default(30),
});

export const listInsurancePaymentsQuerySchema = z.object({
  policyId: z.string().uuid('Invalid policy ID').optional(),
  policyTermId: z.string().uuid('Invalid policy term ID').optional(),
  paymentMethod: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .pipe(z.enum(INSURANCE_PAYMENT_METHODS))
    .optional(),
  startDate: insuranceDateField('Start date').optional(),
  endDate: insuranceDateField('End date').optional(),
  page: z.coerce.number().int().min(1).max(10000).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
});



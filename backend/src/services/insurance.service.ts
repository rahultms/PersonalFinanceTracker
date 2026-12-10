import crypto from 'node:crypto';
import Decimal from 'decimal.js';
import { executeTransaction, getRawPgClient, type RawSqlClient } from '../db/index.ts';
import { ApiError } from '../middleware/error.middleware.ts';
import {
  getIndiaBusinessDateString,
  type INSURANCE_EFFECTIVE_STATUSES,
  type INSURANCE_MANUAL_EDITABLE_STATUSES,
  type INSURANCE_PAYMENT_METHODS,
  type INSURANCE_POLICY_TYPES,
  type INSURANCE_PREMIUM_FREQUENCIES,
  type INSURANCE_STORED_STATUSES,
} from '../utils/validation.ts';

export type InsurancePolicyType = (typeof INSURANCE_POLICY_TYPES)[number];
export type InsurancePremiumFrequency = (typeof INSURANCE_PREMIUM_FREQUENCIES)[number];
export type InsuranceStoredStatus = (typeof INSURANCE_STORED_STATUSES)[number];
export type InsuranceManualEditableStatus = (typeof INSURANCE_MANUAL_EDITABLE_STATUSES)[number];
export type InsuranceEffectiveStatus = (typeof INSURANCE_EFFECTIVE_STATUSES)[number];
export type InsurancePaymentMethod = (typeof INSURANCE_PAYMENT_METHODS)[number];

export type InsuranceRenewalStatus =
  | 'CURRENT'
  | 'UPCOMING'
  | 'RENEWAL_OVERDUE'
  | 'EXPIRED'
  | 'LAPSED'
  | 'NOT_APPLICABLE';

export type InsuranceTermStatus = 'ACTIVE' | 'RENEWED' | 'EXPIRED' | 'CANCELLED';
export type InsuranceRenewalType = 'CONTIGUOUS' | 'EARLY' | 'GAP' | 'REINSTATEMENT';

export interface InsurancePolicyDto {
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

export interface InsurancePolicyTermDto {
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

export interface InsuranceTermAmendmentDto {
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

export interface InsurancePremiumPaymentDto {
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

export interface InsurancePolicyDetailDto extends InsurancePolicyDto {
  terms: InsurancePolicyTermDto[];
  amendments: InsuranceTermAmendmentDto[];
  payments: InsurancePremiumPaymentDto[];
}

export interface InsuranceTypeDistributionItem {
  policyType: InsurancePolicyType;
  count: number;
  totalSumInsured: string;
  annualizedPremium: string;
  percentage: number;
}

export interface InsuranceDashboardDto {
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
  upcomingRenewals: InsurancePolicyDto[];
  overdueRenewals: InsurancePolicyDto[];
  recentPayments: InsurancePremiumPaymentDto[];
}

export interface InsuranceRenewalsDto {
  asOfDate: string;
  windowDays: number;
  upcomingRenewals: InsurancePolicyDto[];
  overdueRenewals: InsurancePolicyDto[];
  expiredPolicies: InsurancePolicyDto[];
  lapsedPolicies: InsurancePolicyDto[];
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

// ============================================================================
// INTERNAL DB ROW TYPES & HELPERS
// ============================================================================

interface RawPolicyAggRow {
  id: string;
  userId: string;
  policyName: string;
  provider: string;
  policyNumber: string;
  policyType: string;
  insuredMembers: string | null;
  sumInsured: string;
  premiumAmount: string;
  premiumFrequency: string;
  startDate: string;
  endDate: string;
  renewalDate: string;
  nomineeName: string | null;
  nomineeRelation: string | null;
  nomineeContact: string | null;
  notes: string | null;
  status: string;
  archivedFromStatus: string | null;
  archivedAt: string | Date | null;
  isActive: boolean;
  currentTermId: string | null;
  createdAt: string | Date;
  updatedAt: string | Date;
  termCount: number;
  paymentCount: number;
  currentTermPaymentCount: number;
  amendmentCount: number;
  totalPaidAmount: string;
}

interface RawTermRow {
  id: string;
  userId: string;
  policyId: string;
  termNumber: number;
  startDate: string;
  endDate: string;
  renewalDate: string;
  sumInsured: string;
  premiumAmount: string;
  premiumFrequency: string;
  termStatus: string;
  idempotencyKey: string | null;
  requestFingerprint: string | null;
  renewedAt: string | Date | null;
  notes: string | null;
  createdAt: string | Date;
  updatedAt: string | Date;
  paymentCount?: number;
  totalPaidAmount?: string;
}

interface RawPaymentRow {
  id: string;
  userId: string;
  policyId: string;
  policyTermId: string;
  policyName?: string;
  provider?: string;
  policyNumber?: string;
  policyType?: string;
  termNumber?: number;
  paymentDate: string;
  amountPaid: string;
  paymentMethod: string;
  referenceNumber: string | null;
  idempotencyKey?: string | null;
  requestFingerprint?: string | null;
  billingPeriodStart: string | null;
  billingPeriodEnd: string | null;
  notes: string | null;
  createdAt: string | Date;
  updatedAt: string | Date;
}

interface RawAmendmentRow {
  id: string;
  userId: string;
  policyId: string;
  policyTermId: string;
  termNumber?: number;
  reason: string;
  previousValues: string;
  newValues: string;
  amendedAt: string | Date;
}

function getSqlState(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const anyErr = err as { code?: unknown; cause?: { code?: unknown } };
  if (typeof anyErr.code === 'string') return anyErr.code;
  if (anyErr.cause && typeof anyErr.cause.code === 'string') return anyErr.cause.code;
  return undefined;
}

function getConstraintName(err: unknown): string {
  if (!err || typeof err !== 'object') return '';
  const anyErr = err as { constraint?: unknown; cause?: { constraint?: unknown } };
  if (typeof anyErr.constraint === 'string') return anyErr.constraint;
  if (anyErr.cause && typeof anyErr.cause.constraint === 'string') return anyErr.cause.constraint;
  return '';
}

function toIsoTimestamp(val: string | Date | null | undefined): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? String(val) : d.toISOString();
}

function formatMoney2(val: string | number | Decimal): string {
  return new Decimal(val).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}

function parseIsoDateUtcMs(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function diffCalendarDays(fromDateStr: string, toDateStr: string): number {
  return Math.round((parseIsoDateUtcMs(toDateStr) - parseIsoDateUtcMs(fromDateStr)) / 86_400_000);
}

function sha256Hex(payload: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function safeParseSnapshot(raw: string): InsuranceTermSnapshot {
  try {
    return JSON.parse(raw) as InsuranceTermSnapshot;
  } catch {
    return {
      startDate: '',
      endDate: '',
      renewalDate: '',
      sumInsured: '0.00',
      premiumAmount: '0.00',
      premiumFrequency: 'ANNUAL',
    };
  }
}

export function computeAnnualizedPremium(
  premiumAmount: string | Decimal,
  frequency: InsurancePremiumFrequency
): Decimal {
  const amount = new Decimal(premiumAmount || '0');
  switch (frequency) {
    case 'MONTHLY':
      return amount.times(12);
    case 'QUARTERLY':
      return amount.times(4);
    case 'HALF_YEARLY':
      return amount.times(2);
    case 'ANNUAL':
      return amount;
    case 'SINGLE':
      return new Decimal(0);
    default:
      return new Decimal(0);
  }
}

export function computeEffectiveStatus(
  storedStatus: InsuranceStoredStatus,
  isActive: boolean,
  endDate: string,
  today: string
): InsuranceEffectiveStatus {
  if (!isActive || storedStatus === 'ARCHIVED') {
    return 'ARCHIVED';
  }
  if (storedStatus === 'CANCELLED') {
    return 'CANCELLED';
  }
  if (storedStatus === 'LAPSED') {
    return 'LAPSED';
  }
  if (endDate < today) {
    return 'EXPIRED';
  }
  return 'ACTIVE';
}

export function computeRenewalStatus(
  effectiveStatus: InsuranceEffectiveStatus,
  renewalDate: string,
  endDate: string,
  today: string,
  renewalWindowDays = 30
): InsuranceRenewalStatus {
  if (effectiveStatus === 'ARCHIVED' || effectiveStatus === 'CANCELLED') {
    return 'NOT_APPLICABLE';
  }
  if (effectiveStatus === 'EXPIRED') {
    return 'EXPIRED';
  }
  if (effectiveStatus === 'LAPSED') {
    return 'LAPSED';
  }
  // effectiveStatus === 'ACTIVE' (implies today <= endDate)
  if (renewalDate < today && today <= endDate) {
    return 'RENEWAL_OVERDUE';
  }
  const daysToRenewal = diffCalendarDays(today, renewalDate);
  if (daysToRenewal >= 0 && daysToRenewal <= renewalWindowDays) {
    return 'UPCOMING';
  }
  return 'CURRENT';
}

const POLICY_AGG_SELECT = `
  SELECT
    p.id,
    p.user_id AS "userId",
    p.policy_name AS "policyName",
    p.provider,
    p.policy_number AS "policyNumber",
    p.policy_type AS "policyType",
    p.insured_members AS "insuredMembers",
    p.sum_insured::text AS "sumInsured",
    p.premium_amount::text AS "premiumAmount",
    p.premium_frequency AS "premiumFrequency",
    p.start_date::text AS "startDate",
    p.end_date::text AS "endDate",
    p.renewal_date::text AS "renewalDate",
    p.nominee_name AS "nomineeName",
    p.nominee_relation AS "nomineeRelation",
    p.nominee_contact AS "nomineeContact",
    p.notes,
    p.status,
    p.archived_from_status AS "archivedFromStatus",
    p.archived_at AS "archivedAt",
    p.is_active AS "isActive",
    p.current_term_id AS "currentTermId",
    p.created_at AS "createdAt",
    p.updated_at AS "updatedAt",
    COALESCE(tc.term_count, 0)::int AS "termCount",
    COALESCE(pc.payment_count, 0)::int AS "paymentCount",
    COALESCE(cpc.current_term_payment_count, 0)::int AS "currentTermPaymentCount",
    COALESCE(ac.amendment_count, 0)::int AS "amendmentCount",
    COALESCE(pc.total_paid_amount, 0.00)::numeric(18,2)::text AS "totalPaidAmount"
  FROM insurance_policies p
  LEFT JOIN (
    SELECT policy_id, COUNT(*)::int AS term_count
    FROM insurance_policy_terms
    WHERE user_id = $1
    GROUP BY policy_id
  ) tc ON tc.policy_id = p.id
  LEFT JOIN (
    SELECT policy_id, COUNT(*)::int AS payment_count, COALESCE(SUM(amount_paid), 0)::numeric(18,2) AS total_paid_amount
    FROM insurance_premium_payments
    WHERE user_id = $1
    GROUP BY policy_id
  ) pc ON pc.policy_id = p.id
  LEFT JOIN (
    SELECT policy_term_id, COUNT(*)::int AS current_term_payment_count
    FROM insurance_premium_payments
    WHERE user_id = $1
    GROUP BY policy_term_id
  ) cpc ON cpc.policy_term_id = p.current_term_id
  LEFT JOIN (
    SELECT policy_id, COUNT(*)::int AS amendment_count
    FROM insurance_policy_term_amendments
    WHERE user_id = $1
    GROUP BY policy_id
  ) ac ON ac.policy_id = p.id
`;

function mapPolicyRow(
  row: RawPolicyAggRow,
  today: string,
  renewalWindowDays = 30
): InsurancePolicyDto {
  const storedStatus = row.status as InsuranceStoredStatus;
  const effectiveStatus = computeEffectiveStatus(storedStatus, Boolean(row.isActive), row.endDate, today);
  const renewalStatus = computeRenewalStatus(
    effectiveStatus,
    row.renewalDate,
    row.endDate,
    today,
    renewalWindowDays
  );
  const frequency = row.premiumFrequency as InsurancePremiumFrequency;
  const annualized = computeAnnualizedPremium(row.premiumAmount, frequency).toFixed(2);
  const currentTermPaymentCount = Number(row.currentTermPaymentCount || 0);

  return {
    id: row.id,
    userId: row.userId,
    policyName: row.policyName,
    provider: row.provider,
    policyNumber: row.policyNumber,
    policyType: row.policyType as InsurancePolicyType,
    insuredMembers: row.insuredMembers ?? null,
    sumInsured: formatMoney2(row.sumInsured),
    premiumAmount: formatMoney2(row.premiumAmount),
    premiumFrequency: frequency,
    startDate: row.startDate,
    endDate: row.endDate,
    renewalDate: row.renewalDate,
    nomineeName: row.nomineeName ?? null,
    nomineeRelation: row.nomineeRelation ?? null,
    nomineeContact: row.nomineeContact ?? null,
    notes: row.notes ?? null,
    status: storedStatus,
    effectiveStatus,
    renewalStatus,
    isTermExpired: row.endDate < today,
    daysUntilRenewal: diffCalendarDays(today, row.renewalDate),
    daysUntilExpiry: diffCalendarDays(today, row.endDate),
    archivedFromStatus: (row.archivedFromStatus as InsuranceManualEditableStatus | null) ?? null,
    archivedAt: toIsoTimestamp(row.archivedAt),
    isActive: Boolean(row.isActive),
    currentTermId: row.currentTermId ?? null,
    annualizedPremium: annualized,
    currentTermPaymentCount,
    isCurrentTermLocked: currentTermPaymentCount > 0,
    termCount: Number(row.termCount || 0),
    paymentCount: Number(row.paymentCount || 0),
    amendmentCount: Number(row.amendmentCount || 0),
    totalPaidAmount: formatMoney2(row.totalPaidAmount || '0.00'),
    createdAt: toIsoTimestamp(row.createdAt) || new Date().toISOString(),
    updatedAt: toIsoTimestamp(row.updatedAt) || new Date().toISOString(),
  };
}

function mapTermRowsWithGaps(rows: RawTermRow[]): InsurancePolicyTermDto[] {
  // Sort ascending by term_number to compute coverage gap vs previous term cleanly
  const asc = [...rows].sort((a, b) => a.termNumber - b.termNumber);
  const mappedAsc: InsurancePolicyTermDto[] = asc.map((row, idx) => {
    let gapDaysFromPreviousTerm: number | null = null;
    if (idx > 0) {
      const prev = asc[idx - 1];
      gapDaysFromPreviousTerm = Math.max(0, diffCalendarDays(prev.endDate, row.startDate) - 1);
    }
    return {
      id: row.id,
      userId: row.userId,
      policyId: row.policyId,
      termNumber: Number(row.termNumber),
      startDate: row.startDate,
      endDate: row.endDate,
      renewalDate: row.renewalDate,
      sumInsured: formatMoney2(row.sumInsured),
      premiumAmount: formatMoney2(row.premiumAmount),
      premiumFrequency: row.premiumFrequency as InsurancePremiumFrequency,
      termStatus: row.termStatus as InsuranceTermStatus,
      renewedAt: toIsoTimestamp(row.renewedAt),
      notes: row.notes ?? null,
      paymentCount: Number(row.paymentCount || 0),
      totalPaidAmount: formatMoney2(row.totalPaidAmount || '0.00'),
      gapDaysFromPreviousTerm,
      createdAt: toIsoTimestamp(row.createdAt) || new Date().toISOString(),
      updatedAt: toIsoTimestamp(row.updatedAt) || new Date().toISOString(),
    };
  });
  // Return newest term first
  return mappedAsc.reverse();
}

function mapPaymentRow(row: RawPaymentRow): InsurancePremiumPaymentDto {
  return {
    id: row.id,
    userId: row.userId,
    policyId: row.policyId,
    policyTermId: row.policyTermId,
    ...(row.policyName !== undefined ? { policyName: row.policyName } : {}),
    ...(row.provider !== undefined ? { provider: row.provider } : {}),
    ...(row.policyNumber !== undefined ? { policyNumber: row.policyNumber } : {}),
    ...(row.policyType !== undefined ? { policyType: row.policyType as InsurancePolicyType } : {}),
    ...(row.termNumber !== undefined ? { termNumber: Number(row.termNumber) } : {}),
    paymentDate: row.paymentDate,
    amountPaid: formatMoney2(row.amountPaid),
    paymentMethod: row.paymentMethod as InsurancePaymentMethod,
    referenceNumber: row.referenceNumber ?? null,
    billingPeriodStart: row.billingPeriodStart ?? null,
    billingPeriodEnd: row.billingPeriodEnd ?? null,
    notes: row.notes ?? null,
    createdAt: toIsoTimestamp(row.createdAt) || new Date().toISOString(),
    updatedAt: toIsoTimestamp(row.updatedAt) || new Date().toISOString(),
  };
}

function mapAmendmentRow(row: RawAmendmentRow): InsuranceTermAmendmentDto {
  return {
    id: row.id,
    userId: row.userId,
    policyId: row.policyId,
    policyTermId: row.policyTermId,
    ...(row.termNumber !== undefined ? { termNumber: Number(row.termNumber) } : {}),
    reason: row.reason,
    previousValues: safeParseSnapshot(row.previousValues),
    newValues: safeParseSnapshot(row.newValues),
    amendedAt: toIsoTimestamp(row.amendedAt) || new Date().toISOString(),
  };
}

function mapKnownDbConstraintError(err: unknown): never {
  const code = getSqlState(err);
  const constraint = getConstraintName(err);
  const message = err instanceof Error ? err.message : '';

  if (code === '23505') {
    if (constraint === 'uq_ins_policies_user_active_number' || message.includes('uq_ins_policies_user_active_number')) {
      throw new ApiError(409, 'An active insurance policy with this policy number already exists.', {
        code: 'DUPLICATE_POLICY_NUMBER',
        expose: true,
        cause: err,
      });
    }
    if (constraint === 'uq_ins_payments_user_policy_ref' || message.includes('uq_ins_payments_user_policy_ref')) {
      throw new ApiError(409, 'A payment with this reference number is already recorded for this policy.', {
        code: 'DUPLICATE_PAYMENT_REFERENCE',
        expose: true,
        cause: err,
      });
    }
    if (
      constraint === 'uq_ins_payments_user_idempotency' ||
      constraint === 'uq_ins_policy_terms_user_idem' ||
      message.includes('idempotency')
    ) {
      throw new ApiError(409, 'This idempotency key has already been used.', {
        code: 'IDEMPOTENCY_KEY_CONFLICT',
        expose: true,
        cause: err,
      });
    }
  }

  if (code === 'P0001' && /Overlapping insurance policy term period/i.test(message)) {
    throw new ApiError(409, 'Policy term dates overlap with an existing coverage term for this policy.', {
      code: 'TERM_DATE_OVERLAP',
      expose: true,
      cause: err,
    });
  }

  if (code === '23001') {
    throw new ApiError(
      409,
      'This insurance record has historical terms, payments, or amendments and cannot be permanently deleted.',
      {
        code: 'POLICY_HAS_HISTORY',
        expose: true,
        cause: err,
      }
    );
  }

  throw err;
}

export class InsuranceService {
  private static async fetchPolicyAggById(
    client: RawSqlClient,
    userId: string,
    policyId: string,
    today: string,
    renewalWindowDays = 30
  ): Promise<InsurancePolicyDto | null> {
    const res = await client.query(
      `${POLICY_AGG_SELECT} WHERE p.user_id = $1 AND p.id = $2`,
      [userId, policyId]
    );
    if (res.rows.length === 0) {
      return null;
    }
    return mapPolicyRow(res.rows[0] as RawPolicyAggRow, today, renewalWindowDays);
  }

  private static async fetchPolicyTermsWithPayments(
    client: RawSqlClient,
    userId: string,
    policyId: string,
    orderDirection: 'ASC' | 'DESC' = 'DESC'
  ): Promise<RawTermRow[]> {
    const orderSql = orderDirection === 'ASC' ? 'ASC' : 'DESC';
    const res = await client.query(
      `SELECT
         t.id,
         t.user_id AS "userId",
         t.policy_id AS "policyId",
         t.term_number AS "termNumber",
         t.start_date::text AS "startDate",
         t.end_date::text AS "endDate",
         t.renewal_date::text AS "renewalDate",
         t.sum_insured::text AS "sumInsured",
         t.premium_amount::text AS "premiumAmount",
         t.premium_frequency AS "premiumFrequency",
         t.term_status AS "termStatus",
         t.renewed_at AS "renewedAt",
         t.notes,
         t.created_at AS "createdAt",
         t.updated_at AS "updatedAt",
         COALESCE(pc.payment_count, 0)::int AS "paymentCount",
         COALESCE(pc.total_paid_amount, 0.00)::numeric(18,2)::text AS "totalPaidAmount"
       FROM insurance_policy_terms t
       LEFT JOIN (
         SELECT policy_term_id, COUNT(*)::int AS payment_count, COALESCE(SUM(amount_paid), 0)::numeric(18,2) AS total_paid_amount
         FROM insurance_premium_payments
         WHERE user_id = $1 AND policy_id = $2
         GROUP BY policy_term_id
       ) pc ON pc.policy_term_id = t.id
       WHERE t.user_id = $1 AND t.policy_id = $2
       ORDER BY t.term_number ${orderSql}`,
      [userId, policyId]
    );
    return res.rows as RawTermRow[];
  }

  // ==========================================================================
  // 1. DASHBOARD
  // ==========================================================================
  static async getDashboard(
    userId: string,
    options: { renewalWindowDays?: number; todayOverride?: string } = {}
  ): Promise<InsuranceDashboardDto> {
    const renewalWindowDays = options.renewalWindowDays ?? 30;
    const today = options.todayOverride || getIndiaBusinessDateString();
    const currentYear = today.slice(0, 4);
    const yearStart = `${currentYear}-01-01`;

    const client = await getRawPgClient();

    const [policiesRes, paymentTotalsRes, recentPaymentsRes] = await Promise.all([
      client.query(
        `${POLICY_AGG_SELECT} WHERE p.user_id = $1 ORDER BY p.renewal_date ASC, p.created_at DESC`,
        [userId]
      ),
      client.query(
        `SELECT
           COALESCE(SUM(amount_paid), 0)::numeric(18,2)::text AS "totalPaidAllTime",
           COALESCE(SUM(CASE WHEN payment_date >= $2::date AND payment_date <= $3::date THEN amount_paid ELSE 0 END), 0)::numeric(18,2)::text AS "totalPaidYtd"
         FROM insurance_premium_payments
         WHERE user_id = $1`,
        [userId, yearStart, today]
      ),
      client.query(
        `SELECT
           pay.id,
           pay.user_id AS "userId",
           pay.policy_id AS "policyId",
           pay.policy_term_id AS "policyTermId",
           p.policy_name AS "policyName",
           p.provider,
           p.policy_number AS "policyNumber",
           p.policy_type AS "policyType",
           t.term_number AS "termNumber",
           pay.payment_date::text AS "paymentDate",
           pay.amount_paid::text AS "amountPaid",
           pay.payment_method AS "paymentMethod",
           pay.reference_number AS "referenceNumber",
           pay.billing_period_start::text AS "billingPeriodStart",
           pay.billing_period_end::text AS "billingPeriodEnd",
           pay.notes,
           pay.created_at AS "createdAt",
           pay.updated_at AS "updatedAt"
         FROM insurance_premium_payments pay
         JOIN insurance_policies p ON p.id = pay.policy_id AND p.user_id = pay.user_id
         JOIN insurance_policy_terms t ON t.id = pay.policy_term_id AND t.policy_id = pay.policy_id AND t.user_id = pay.user_id
         WHERE pay.user_id = $1
         ORDER BY pay.payment_date DESC, pay.created_at DESC
         LIMIT 10`,
        [userId]
      ),
    ]);

    const policies = (policiesRes.rows as RawPolicyAggRow[]).map((row) =>
      mapPolicyRow(row, today, renewalWindowDays)
    );

    let totalActivePolicies = 0;
    let totalSumInsured = new Decimal(0);
    let annualizedPremium = new Decimal(0);
    let expiredPoliciesCount = 0;
    let lapsedPoliciesCount = 0;
    let cancelledPoliciesCount = 0;
    let archivedPoliciesCount = 0;

    const upcomingRenewals: InsurancePolicyDto[] = [];
    const overdueRenewals: InsurancePolicyDto[] = [];

    const typeBucket = new Map<
      InsurancePolicyType,
      { count: number; totalSumInsured: Decimal; annualizedPremium: Decimal }
    >();

    for (const p of policies) {
      if (p.effectiveStatus === 'ACTIVE') {
        totalActivePolicies += 1;
        const sumDec = new Decimal(p.sumInsured);
        const annDec = new Decimal(p.annualizedPremium);
        totalSumInsured = totalSumInsured.plus(sumDec);
        annualizedPremium = annualizedPremium.plus(annDec);

        const existing = typeBucket.get(p.policyType) || {
          count: 0,
          totalSumInsured: new Decimal(0),
          annualizedPremium: new Decimal(0),
        };
        existing.count += 1;
        existing.totalSumInsured = existing.totalSumInsured.plus(sumDec);
        existing.annualizedPremium = existing.annualizedPremium.plus(annDec);
        typeBucket.set(p.policyType, existing);

        if (p.renewalStatus === 'UPCOMING') {
          upcomingRenewals.push(p);
        } else if (p.renewalStatus === 'RENEWAL_OVERDUE') {
          overdueRenewals.push(p);
        }
      } else if (p.effectiveStatus === 'EXPIRED') {
        expiredPoliciesCount += 1;
      } else if (p.effectiveStatus === 'LAPSED') {
        lapsedPoliciesCount += 1;
      } else if (p.effectiveStatus === 'CANCELLED') {
        cancelledPoliciesCount += 1;
      } else if (p.effectiveStatus === 'ARCHIVED') {
        archivedPoliciesCount += 1;
      }
    }

    upcomingRenewals.sort((a, b) => a.renewalDate.localeCompare(b.renewalDate));
    overdueRenewals.sort((a, b) => a.renewalDate.localeCompare(b.renewalDate));

    const distributionByType: InsuranceTypeDistributionItem[] = Array.from(typeBucket.entries())
      .map(([policyType, stats]) => {
        const percentage = totalSumInsured.greaterThan(0)
          ? stats.totalSumInsured
              .dividedBy(totalSumInsured)
              .times(100)
              .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
              .toNumber()
          : totalActivePolicies > 0
            ? new Decimal(stats.count)
                .dividedBy(totalActivePolicies)
                .times(100)
                .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
                .toNumber()
            : 0;
        return {
          policyType,
          count: stats.count,
          totalSumInsured: stats.totalSumInsured.toFixed(2),
          annualizedPremium: stats.annualizedPremium.toFixed(2),
          percentage,
        };
      })
      .sort((a, b) => new Decimal(b.totalSumInsured).comparedTo(new Decimal(a.totalSumInsured)));

    const totalsRow = paymentTotalsRes.rows[0] || {};

    return {
      asOfDate: today,
      renewalWindowDays,
      totalActivePolicies,
      totalSumInsured: totalSumInsured.toFixed(2),
      annualizedPremium: annualizedPremium.toFixed(2),
      totalPaidAllTime: formatMoney2(totalsRow.totalPaidAllTime || '0.00'),
      totalPaidYtd: formatMoney2(totalsRow.totalPaidYtd || '0.00'),
      upcomingRenewalsCount: upcomingRenewals.length,
      overdueRenewalsCount: overdueRenewals.length,
      expiredPoliciesCount,
      lapsedPoliciesCount,
      cancelledPoliciesCount,
      archivedPoliciesCount,
      distributionByType,
      upcomingRenewals,
      overdueRenewals,
      recentPayments: (recentPaymentsRes.rows as RawPaymentRow[]).map(mapPaymentRow),
    };
  }

  // ==========================================================================
  // 2. LIST POLICIES (FILTER, SEARCH, SORT, PAGINATE)
  // ==========================================================================
  static async listPolicies(
    userId: string,
    query: {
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
      todayOverride?: string;
    } = {}
  ): Promise<PaginatedResult<InsurancePolicyDto>> {
    const today = query.todayOverride || getIndiaBusinessDateString();
    const renewalWindowDays = query.renewalWindowDays ?? 30;
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const sortBy = query.sortBy ?? 'renewalDate';
    const sortOrder = query.sortOrder === 'desc' ? 'DESC' : 'ASC';

    const client = await getRawPgClient();
    const conditions: string[] = ['p.user_id = $1'];
    const params: unknown[] = [userId];

    // Archived visibility: exclude archived unless explicitly requested or filtered for ARCHIVED
    const explicitlyAskingArchived =
      query.includeArchived === true ||
      query.status === 'ARCHIVED' ||
      query.storedStatus === 'ARCHIVED';
    if (!explicitlyAskingArchived) {
      conditions.push('p.is_active = TRUE');
    }

    if (query.policyType) {
      params.push(query.policyType);
      conditions.push(`p.policy_type = $${params.length}`);
    }

    if (query.storedStatus) {
      params.push(query.storedStatus);
      conditions.push(`p.status = $${params.length}`);
    }

    // Computed effectiveStatus SQL predicate (always respects stored manual status precedence)
    if (query.status) {
      if (query.status === 'ARCHIVED') {
        conditions.push(`(p.is_active = FALSE OR p.status = 'ARCHIVED')`);
      } else if (query.status === 'CANCELLED') {
        conditions.push(`(p.is_active = TRUE AND p.status = 'CANCELLED')`);
      } else if (query.status === 'LAPSED') {
        conditions.push(`(p.is_active = TRUE AND p.status = 'LAPSED')`);
      } else if (query.status === 'EXPIRED') {
        params.push(today);
        conditions.push(`(p.is_active = TRUE AND p.status = 'ACTIVE' AND p.end_date < $${params.length}::date)`);
      } else if (query.status === 'ACTIVE') {
        params.push(today);
        conditions.push(`(p.is_active = TRUE AND p.status = 'ACTIVE' AND p.end_date >= $${params.length}::date)`);
      }
    }

    if (query.search && query.search.trim().length > 0) {
      params.push(`%${query.search.trim()}%`);
      const idx = params.length;
      conditions.push(
        `(p.policy_name ILIKE $${idx} OR p.provider ILIKE $${idx} OR p.policy_number ILIKE $${idx} OR COALESCE(p.insured_members, '') ILIKE $${idx})`
      );
    }

    // Strict allowlisted ORDER BY mapping (never interpolates untrusted input)
    const ORDER_COLUMN_MAP: Record<string, string> = {
      renewalDate: 'p.renewal_date',
      endDate: 'p.end_date',
      premiumAmount: 'p.premium_amount',
      sumInsured: 'p.sum_insured',
      policyName: 'LOWER(p.policy_name)',
      createdAt: 'p.created_at',
    };
    const orderCol = ORDER_COLUMN_MAP[sortBy] || 'p.renewal_date';
    const whereClause = `WHERE ${conditions.join(' AND ')}`;

    const countRes = await client.query(
      `SELECT COUNT(*)::int AS total FROM insurance_policies p ${whereClause}`,
      params
    );
    const total = Number(countRes.rows[0]?.total || 0);
    const offset = (page - 1) * limit;

    const listParams = [...params, limit, offset];
    const listRes = await client.query(
      `${POLICY_AGG_SELECT}
       ${whereClause}
       ORDER BY ${orderCol} ${sortOrder}, p.created_at DESC
       LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
      listParams
    );

    const items = (listRes.rows as RawPolicyAggRow[]).map((row) =>
      mapPolicyRow(row, today, renewalWindowDays)
    );

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  // ==========================================================================
  // 3. POLICY DETAIL (POLICY + TERMS + AMENDMENTS + PAYMENTS)
  // ==========================================================================
  static async getPolicyDetail(
    userId: string,
    policyId: string,
    options: { renewalWindowDays?: number; todayOverride?: string } = {}
  ): Promise<InsurancePolicyDetailDto | null> {
    const today = options.todayOverride || getIndiaBusinessDateString();
    const renewalWindowDays = options.renewalWindowDays ?? 30;
    const client = await getRawPgClient();

    const policy = await this.fetchPolicyAggById(client, userId, policyId, today, renewalWindowDays);
    if (!policy) {
      return null;
    }

    const [termsRes, amendmentsRes, paymentsRes] = await Promise.all([
      client.query(
        `SELECT
           t.id,
           t.user_id AS "userId",
           t.policy_id AS "policyId",
           t.term_number AS "termNumber",
           t.start_date::text AS "startDate",
           t.end_date::text AS "endDate",
           t.renewal_date::text AS "renewalDate",
           t.sum_insured::text AS "sumInsured",
           t.premium_amount::text AS "premiumAmount",
           t.premium_frequency AS "premiumFrequency",
           t.term_status AS "termStatus",
           t.renewed_at AS "renewedAt",
           t.notes,
           t.created_at AS "createdAt",
           t.updated_at AS "updatedAt",
           COALESCE(pc.payment_count, 0)::int AS "paymentCount",
           COALESCE(pc.total_paid_amount, 0.00)::numeric(18,2)::text AS "totalPaidAmount"
         FROM insurance_policy_terms t
         LEFT JOIN (
           SELECT policy_term_id, COUNT(*)::int AS payment_count, COALESCE(SUM(amount_paid), 0)::numeric(18,2) AS total_paid_amount
           FROM insurance_premium_payments
           WHERE user_id = $1 AND policy_id = $2
           GROUP BY policy_term_id
         ) pc ON pc.policy_term_id = t.id
         WHERE t.user_id = $1 AND t.policy_id = $2
         ORDER BY t.term_number DESC`,
        [userId, policyId]
      ),
      client.query(
        `SELECT
           a.id,
           a.user_id AS "userId",
           a.policy_id AS "policyId",
           a.policy_term_id AS "policyTermId",
           t.term_number AS "termNumber",
           a.reason,
           a.previous_values AS "previousValues",
           a.new_values AS "newValues",
           a.amended_at AS "amendedAt"
         FROM insurance_policy_term_amendments a
         JOIN insurance_policy_terms t
           ON t.id = a.policy_term_id AND t.policy_id = a.policy_id AND t.user_id = a.user_id
         WHERE a.user_id = $1 AND a.policy_id = $2
         ORDER BY a.amended_at DESC`,
        [userId, policyId]
      ),
      client.query(
        `SELECT
           pay.id,
           pay.user_id AS "userId",
           pay.policy_id AS "policyId",
           pay.policy_term_id AS "policyTermId",
           t.term_number AS "termNumber",
           pay.payment_date::text AS "paymentDate",
           pay.amount_paid::text AS "amountPaid",
           pay.payment_method AS "paymentMethod",
           pay.reference_number AS "referenceNumber",
           pay.billing_period_start::text AS "billingPeriodStart",
           pay.billing_period_end::text AS "billingPeriodEnd",
           pay.notes,
           pay.created_at AS "createdAt",
           pay.updated_at AS "updatedAt"
         FROM insurance_premium_payments pay
         JOIN insurance_policy_terms t
           ON t.id = pay.policy_term_id AND t.policy_id = pay.policy_id AND t.user_id = pay.user_id
         WHERE pay.user_id = $1 AND pay.policy_id = $2
         ORDER BY pay.payment_date DESC, pay.created_at DESC`,
        [userId, policyId]
      ),
    ]);

    return {
      ...policy,
      terms: mapTermRowsWithGaps(termsRes.rows as RawTermRow[]),
      amendments: (amendmentsRes.rows as RawAmendmentRow[]).map(mapAmendmentRow),
      payments: (paymentsRes.rows as RawPaymentRow[]).map(mapPaymentRow),
    };
  }

  // ==========================================================================
  // 4. CREATE POLICY + INITIAL TERM #1 ATOMICALLY
  // ==========================================================================
  static async createPolicy(
    userId: string,
    data: {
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
    },
    options: { todayOverride?: string } = {}
  ): Promise<InsurancePolicyDetailDto> {
    const today = options.todayOverride || getIndiaBusinessDateString();
    const sumInsured = formatMoney2(data.sumInsured);
    const premiumAmount = formatMoney2(data.premiumAmount);
    const storedStatus: InsuranceManualEditableStatus = data.status ?? 'ACTIVE';

    try {
      const createdPolicyId = await executeTransaction(async (tx) => {
        // Check duplicate active policy number for this user
        const dupRes = await tx.query(
          `SELECT id FROM insurance_policies
           WHERE user_id = $1
             AND is_active = TRUE
             AND LOWER(BTRIM(policy_number, E' \t\n\r')) = LOWER($2)`,
          [userId, data.policyNumber.trim()]
        );
        if (dupRes.rows.length > 0) {
          throw new ApiError(409, 'An active insurance policy with this policy number already exists.', {
            code: 'DUPLICATE_POLICY_NUMBER',
            expose: true,
          });
        }

        // 1. Insert policy row (current_term_id temporarily NULL inside the transaction)
        const polRes = await tx.query(
          `INSERT INTO insurance_policies (
             user_id, policy_name, provider, policy_number, policy_type,
             insured_members, sum_insured, premium_amount, premium_frequency,
             start_date, end_date, renewal_date,
             nominee_name, nominee_relation, nominee_contact, notes,
             status, is_active, current_term_id
           ) VALUES (
             $1, $2, $3, $4, $5,
             $6, $7, $8, $9,
             $10::date, $11::date, $12::date,
             $13, $14, $15, $16,
             $17, TRUE, NULL
           )
           RETURNING id`,
          [
            userId,
            data.policyName.trim(),
            data.provider.trim(),
            data.policyNumber.trim(),
            data.policyType,
            data.insuredMembers ?? null,
            sumInsured,
            premiumAmount,
            data.premiumFrequency,
            data.startDate,
            data.endDate,
            data.renewalDate,
            data.nomineeName ?? null,
            data.nomineeRelation ?? null,
            data.nomineeContact ?? null,
            data.notes ?? null,
            storedStatus,
          ]
        );
        const policyId = polRes.rows[0].id as string;

        // 2. Atomically create initial Term #1
        const termRes = await tx.query(
          `INSERT INTO insurance_policy_terms (
             user_id, policy_id, term_number,
             start_date, end_date, renewal_date,
             sum_insured, premium_amount, premium_frequency,
             term_status, notes
           ) VALUES (
             $1, $2, 1,
             $3::date, $4::date, $5::date,
             $6, $7, $8,
             'ACTIVE', $9
           )
           RETURNING id`,
          [
            userId,
            policyId,
            data.startDate,
            data.endDate,
            data.renewalDate,
            sumInsured,
            premiumAmount,
            data.premiumFrequency,
            data.notes ?? null,
          ]
        );
        const termId = termRes.rows[0].id as string;

        // 3. Link current_term_id on parent policy (enforced by composite FK fk_ins_policies_current_term)
        await tx.query(
          `UPDATE insurance_policies
           SET current_term_id = $1, updated_at = NOW()
           WHERE id = $2 AND user_id = $3`,
          [termId, policyId, userId]
        );

        return policyId;
      });

      const detail = await this.getPolicyDetail(userId, createdPolicyId, { todayOverride: today });
      if (!detail) {
        throw new ApiError(500, 'Failed to load created insurance policy.');
      }
      return detail;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      mapKnownDbConstraintError(err);
    }
  }

  // ==========================================================================
  // 5. UPDATE POLICY (METADATA ALWAYS EDITABLE; TERM LOCKED AFTER PAYMENTS)
  // ==========================================================================
  static async updatePolicy(
    userId: string,
    policyId: string,
    data: {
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
    },
    options: { todayOverride?: string } = {}
  ): Promise<InsurancePolicyDto> {
    const today = options.todayOverride || getIndiaBusinessDateString();

    try {
      await executeTransaction(async (tx) => {
        const polRes = await tx.query(
          `SELECT
             id, user_id AS "userId", policy_number AS "policyNumber",
             sum_insured::text AS "sumInsured", premium_amount::text AS "premiumAmount",
             premium_frequency AS "premiumFrequency",
             start_date::text AS "startDate", end_date::text AS "endDate", renewal_date::text AS "renewalDate",
             status, is_active AS "isActive", current_term_id AS "currentTermId"
           FROM insurance_policies
           WHERE id = $1 AND user_id = $2
           FOR UPDATE`,
          [policyId, userId]
        );
        if (polRes.rows.length === 0) {
          throw new ApiError(404, 'Insurance policy not found.', {
            code: 'POLICY_NOT_FOUND',
            expose: true,
          });
        }

        const existing = polRes.rows[0];
        if (!existing.isActive || existing.status === 'ARCHIVED') {
          throw new ApiError(409, 'Archived policies cannot be modified. Restore the policy first.', {
            code: 'INVALID_POLICY_STATE',
            expose: true,
          });
        }

        // Check active policy number uniqueness if changing policyNumber
        if (data.policyNumber !== undefined) {
          const dupRes = await tx.query(
            `SELECT id FROM insurance_policies
             WHERE user_id = $1
               AND is_active = TRUE
               AND id <> $2
               AND LOWER(BTRIM(policy_number, E' \t\n\r')) = LOWER($3)`,
            [userId, policyId, data.policyNumber.trim()]
          );
          if (dupRes.rows.length > 0) {
            throw new ApiError(409, 'An active insurance policy with this policy number already exists.', {
              code: 'DUPLICATE_POLICY_NUMBER',
              expose: true,
            });
          }
        }

        // Detect whether any protected term field is actually changing
        const nextSumInsured =
          data.sumInsured !== undefined ? formatMoney2(data.sumInsured) : formatMoney2(existing.sumInsured);
        const nextPremiumAmount =
          data.premiumAmount !== undefined ? formatMoney2(data.premiumAmount) : formatMoney2(existing.premiumAmount);
        const nextPremiumFrequency = data.premiumFrequency ?? existing.premiumFrequency;
        const nextStartDate = data.startDate ?? existing.startDate;
        const nextEndDate = data.endDate ?? existing.endDate;
        const nextRenewalDate = data.renewalDate ?? existing.renewalDate;

        const protectedFieldsChanged =
          nextSumInsured !== formatMoney2(existing.sumInsured) ||
          nextPremiumAmount !== formatMoney2(existing.premiumAmount) ||
          nextPremiumFrequency !== existing.premiumFrequency ||
          nextStartDate !== existing.startDate ||
          nextEndDate !== existing.endDate ||
          nextRenewalDate !== existing.renewalDate;

        if (protectedFieldsChanged) {
          if (!existing.currentTermId) {
            throw new ApiError(409, 'Policy does not have an active term to modify.', {
              code: 'INVALID_POLICY_STATE',
              expose: true,
            });
          }

          // Check whether current term already has recorded payments
          const payCountRes = await tx.query(
            `SELECT COUNT(*)::int AS count
             FROM insurance_premium_payments
             WHERE user_id = $1 AND policy_id = $2 AND policy_term_id = $3`,
            [userId, policyId, existing.currentTermId]
          );
          const currentTermPayments = Number(payCountRes.rows[0]?.count || 0);

          if (currentTermPayments > 0) {
            throw new ApiError(
              409,
              'Coverage dates, sum insured, premium amount, and frequency are locked after payments are recorded on the current term. Use the explicit term amendment or policy renewal workflow instead.',
              {
                code: 'TERM_LOCKED_AFTER_PAYMENTS',
                expose: true,
              }
            );
          }

          if (nextEndDate < nextStartDate) {
            throw new ApiError(400, 'Policy end date cannot be before start date.', {
              code: 'INVALID_DATE_RANGE',
              expose: true,
            });
          }
          if (nextRenewalDate < nextStartDate) {
            throw new ApiError(400, 'Policy renewal date cannot be before start date.', {
              code: 'INVALID_DATE_RANGE',
              expose: true,
            });
          }

          // Verify no overlap with any prior historical terms on this policy
          const overlapRes = await tx.query(
            `SELECT term_number
             FROM insurance_policy_terms
             WHERE policy_id = $1
               AND id <> $2
               AND $3::date <= end_date
               AND start_date <= $4::date
             LIMIT 1`,
            [policyId, existing.currentTermId, nextStartDate, nextEndDate]
          );
          if (overlapRes.rows.length > 0) {
            throw new ApiError(
              409,
              'Updated term dates overlap with an existing historical coverage term for this policy.',
              {
                code: 'TERM_DATE_OVERLAP',
                expose: true,
              }
            );
          }

          // Update ONLY the current active term (never prior RENEWED terms)
          await tx.query(
            `UPDATE insurance_policy_terms
             SET
               start_date = $1::date,
               end_date = $2::date,
               renewal_date = $3::date,
               sum_insured = $4,
               premium_amount = $5,
               premium_frequency = $6,
               updated_at = NOW()
             WHERE id = $7 AND policy_id = $8 AND user_id = $9 AND term_status = 'ACTIVE'`,
            [
              nextStartDate,
              nextEndDate,
              nextRenewalDate,
              nextSumInsured,
              nextPremiumAmount,
              nextPremiumFrequency,
              existing.currentTermId,
              policyId,
              userId,
            ]
          );
        }

        // Build parameterized metadata + mirrored term updates on insurance_policies
        const sets: string[] = [];
        const vals: unknown[] = [];
        const pushSet = (col: string, val: unknown, cast = '') => {
          vals.push(val);
          sets.push(`${col} = $${vals.length}${cast}`);
        };

        if (data.policyName !== undefined) pushSet('policy_name', data.policyName.trim());
        if (data.provider !== undefined) pushSet('provider', data.provider.trim());
        if (data.policyNumber !== undefined) pushSet('policy_number', data.policyNumber.trim());
        if (data.policyType !== undefined) pushSet('policy_type', data.policyType);
        if (data.insuredMembers !== undefined) pushSet('insured_members', data.insuredMembers);
        if (data.nomineeName !== undefined) pushSet('nominee_name', data.nomineeName);
        if (data.nomineeRelation !== undefined) pushSet('nominee_relation', data.nomineeRelation);
        if (data.nomineeContact !== undefined) pushSet('nominee_contact', data.nomineeContact);
        if (data.notes !== undefined) pushSet('notes', data.notes);
        if (data.status !== undefined) pushSet('status', data.status);

        if (protectedFieldsChanged) {
          pushSet('sum_insured', nextSumInsured);
          pushSet('premium_amount', nextPremiumAmount);
          pushSet('premium_frequency', nextPremiumFrequency);
          pushSet('start_date', nextStartDate, '::date');
          pushSet('end_date', nextEndDate, '::date');
          pushSet('renewal_date', nextRenewalDate, '::date');
        }

        if (sets.length > 0) {
          sets.push('updated_at = NOW()');
          vals.push(policyId, userId);
          await tx.query(
            `UPDATE insurance_policies
             SET ${sets.join(', ')}
             WHERE id = $${vals.length - 1} AND user_id = $${vals.length}`,
            vals
          );
        }
      });

      const client = await getRawPgClient();
      const updated = await this.fetchPolicyAggById(client, userId, policyId, today);
      if (!updated) {
        throw new ApiError(404, 'Insurance policy not found.');
      }
      return updated;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      mapKnownDbConstraintError(err);
    }
  }

  // ==========================================================================
  // 6. EXPLICIT CURRENT-TERM AMENDMENT WORKFLOW
  // ==========================================================================
  static async amendCurrentTerm(
    userId: string,
    policyId: string,
    data: {
      reason: string;
      startDate?: string;
      endDate?: string;
      renewalDate?: string;
      sumInsured?: string;
      premiumAmount?: string;
      premiumFrequency?: InsurancePremiumFrequency;
    },
    options: { todayOverride?: string } = {}
  ): Promise<{
    policy: InsurancePolicyDto;
    term: InsurancePolicyTermDto;
    amendment: InsuranceTermAmendmentDto;
  }> {
    const today = options.todayOverride || getIndiaBusinessDateString();

    try {
      const result = await executeTransaction(async (tx) => {
        const polRes = await tx.query(
          `SELECT id, status, is_active AS "isActive", current_term_id AS "currentTermId"
           FROM insurance_policies
           WHERE id = $1 AND user_id = $2
           FOR UPDATE`,
          [policyId, userId]
        );
        if (polRes.rows.length === 0) {
          throw new ApiError(404, 'Insurance policy not found.', {
            code: 'POLICY_NOT_FOUND',
            expose: true,
          });
        }
        const policyRow = polRes.rows[0];
        if (!policyRow.isActive || policyRow.status === 'ARCHIVED') {
          throw new ApiError(409, 'Archived policies cannot be amended. Restore the policy first.', {
            code: 'INVALID_POLICY_STATE',
            expose: true,
          });
        }
        if (!policyRow.currentTermId) {
          throw new ApiError(409, 'Policy does not have an active term to amend.', {
            code: 'INVALID_POLICY_STATE',
            expose: true,
          });
        }

        const termRes = await tx.query(
          `SELECT
             id, user_id AS "userId", policy_id AS "policyId", term_number AS "termNumber",
             start_date::text AS "startDate", end_date::text AS "endDate", renewal_date::text AS "renewalDate",
             sum_insured::text AS "sumInsured", premium_amount::text AS "premiumAmount",
             premium_frequency AS "premiumFrequency", term_status AS "termStatus",
             renewed_at AS "renewedAt", notes, created_at AS "createdAt", updated_at AS "updatedAt"
           FROM insurance_policy_terms
           WHERE id = $1 AND policy_id = $2 AND user_id = $3 AND term_status = 'ACTIVE'
           FOR UPDATE`,
          [policyRow.currentTermId, policyId, userId]
        );
        if (termRes.rows.length === 0) {
          throw new ApiError(409, 'Current active policy term could not be found for amendment.', {
            code: 'INVALID_POLICY_STATE',
            expose: true,
          });
        }
        const currentTerm = termRes.rows[0] as RawTermRow;

        const previousValues: InsuranceTermSnapshot = {
          startDate: currentTerm.startDate,
          endDate: currentTerm.endDate,
          renewalDate: currentTerm.renewalDate,
          sumInsured: formatMoney2(currentTerm.sumInsured),
          premiumAmount: formatMoney2(currentTerm.premiumAmount),
          premiumFrequency: currentTerm.premiumFrequency as InsurancePremiumFrequency,
        };

        const newValues: InsuranceTermSnapshot = {
          startDate: data.startDate ?? previousValues.startDate,
          endDate: data.endDate ?? previousValues.endDate,
          renewalDate: data.renewalDate ?? previousValues.renewalDate,
          sumInsured: data.sumInsured !== undefined ? formatMoney2(data.sumInsured) : previousValues.sumInsured,
          premiumAmount:
            data.premiumAmount !== undefined ? formatMoney2(data.premiumAmount) : previousValues.premiumAmount,
          premiumFrequency: data.premiumFrequency ?? previousValues.premiumFrequency,
        };

        const changed =
          newValues.startDate !== previousValues.startDate ||
          newValues.endDate !== previousValues.endDate ||
          newValues.renewalDate !== previousValues.renewalDate ||
          newValues.sumInsured !== previousValues.sumInsured ||
          newValues.premiumAmount !== previousValues.premiumAmount ||
          newValues.premiumFrequency !== previousValues.premiumFrequency;

        if (!changed) {
          throw new ApiError(400, 'At least one term field must change to record an amendment.', {
            code: 'NO_TERM_CHANGES',
            expose: true,
          });
        }

        if (newValues.endDate < newValues.startDate) {
          throw new ApiError(400, 'Amended end date cannot be before start date.', {
            code: 'INVALID_DATE_RANGE',
            expose: true,
          });
        }
        if (newValues.renewalDate < newValues.startDate) {
          throw new ApiError(400, 'Amended renewal date cannot be before start date.', {
            code: 'INVALID_DATE_RANGE',
            expose: true,
          });
        }

        // Prevent overlap with any other historical term on the same policy
        const overlapRes = await tx.query(
          `SELECT term_number
           FROM insurance_policy_terms
           WHERE policy_id = $1
             AND id <> $2
             AND $3::date <= end_date
             AND start_date <= $4::date
           LIMIT 1`,
          [policyId, currentTerm.id, newValues.startDate, newValues.endDate]
        );
        if (overlapRes.rows.length > 0) {
          throw new ApiError(
            409,
            'Amended term dates overlap with an existing historical coverage term for this policy.',
            {
              code: 'TERM_DATE_OVERLAP',
              expose: true,
            }
          );
        }

        // 1. Update ONLY the current active term
        await tx.query(
          `UPDATE insurance_policy_terms
           SET
             start_date = $1::date,
             end_date = $2::date,
             renewal_date = $3::date,
             sum_insured = $4,
             premium_amount = $5,
             premium_frequency = $6,
             updated_at = NOW()
           WHERE id = $7 AND policy_id = $8 AND user_id = $9 AND term_status = 'ACTIVE'`,
          [
            newValues.startDate,
            newValues.endDate,
            newValues.renewalDate,
            newValues.sumInsured,
            newValues.premiumAmount,
            newValues.premiumFrequency,
            currentTerm.id,
            policyId,
            userId,
          ]
        );

        // 2. Mirror updated current-term fields on parent policy atomically
        await tx.query(
          `UPDATE insurance_policies
           SET
             start_date = $1::date,
             end_date = $2::date,
             renewal_date = $3::date,
             sum_insured = $4,
             premium_amount = $5,
             premium_frequency = $6,
             updated_at = NOW()
           WHERE id = $7 AND user_id = $8`,
          [
            newValues.startDate,
            newValues.endDate,
            newValues.renewalDate,
            newValues.sumInsured,
            newValues.premiumAmount,
            newValues.premiumFrequency,
            policyId,
            userId,
          ]
        );

        // 3. Insert immutable amendment audit record
        const amendRes = await tx.query(
          `INSERT INTO insurance_policy_term_amendments (
             user_id, policy_id, policy_term_id, reason, previous_values, new_values
           ) VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING
             id, user_id AS "userId", policy_id AS "policyId", policy_term_id AS "policyTermId",
             reason, previous_values AS "previousValues", new_values AS "newValues", amended_at AS "amendedAt"`,
          [
            userId,
            policyId,
            currentTerm.id,
            data.reason.trim(),
            JSON.stringify(previousValues),
            JSON.stringify(newValues),
          ]
        );

        const updatedTermRes = await tx.query(
          `SELECT
             t.id, t.user_id AS "userId", t.policy_id AS "policyId", t.term_number AS "termNumber",
             t.start_date::text AS "startDate", t.end_date::text AS "endDate", t.renewal_date::text AS "renewalDate",
             t.sum_insured::text AS "sumInsured", t.premium_amount::text AS "premiumAmount",
             t.premium_frequency AS "premiumFrequency", t.term_status AS "termStatus",
             t.renewed_at AS "renewedAt", t.notes, t.created_at AS "createdAt", t.updated_at AS "updatedAt",
             COALESCE(pc.payment_count, 0)::int AS "paymentCount",
             COALESCE(pc.total_paid_amount, 0.00)::numeric(18,2)::text AS "totalPaidAmount"
           FROM insurance_policy_terms t
           LEFT JOIN (
             SELECT policy_term_id, COUNT(*)::int AS payment_count, COALESCE(SUM(amount_paid), 0)::numeric(18,2) AS total_paid_amount
             FROM insurance_premium_payments
             WHERE user_id = $1 AND policy_id = $2
             GROUP BY policy_term_id
           ) pc ON pc.policy_term_id = t.id
           WHERE t.user_id = $1 AND t.policy_id = $2
           ORDER BY t.term_number ASC`,
          [userId, policyId]
        );

        const mappedTerms = mapTermRowsWithGaps(updatedTermRes.rows as RawTermRow[]);
        const updatedTerm = mappedTerms.find((t) => t.id === currentTerm.id)!;
        const policy = await this.fetchPolicyAggById(tx, userId, policyId, today);
        if (!policy) {
          throw new ApiError(500, 'Failed to load amended insurance policy.');
        }

        const amendment = mapAmendmentRow({
          ...(amendRes.rows[0] as RawAmendmentRow),
          termNumber: currentTerm.termNumber,
        });

        return { policy, term: updatedTerm, amendment };
      });

      return result;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      mapKnownDbConstraintError(err);
    }
  }

  // ==========================================================================
  // 7. EXPLICIT POLICY RENEWAL WORKFLOW
  // ==========================================================================
  static async renewPolicy(
    userId: string,
    policyId: string,
    data: {
      startDate: string;
      endDate: string;
      renewalDate: string;
      sumInsured?: string;
      premiumAmount?: string;
      premiumFrequency?: InsurancePremiumFrequency;
      notes?: string | null;
      reinstateLapsed?: boolean;
      idempotencyKey?: string | null;
    },
    options: { todayOverride?: string } = {}
  ): Promise<{
    policy: InsurancePolicyDto;
    newTerm: InsurancePolicyTermDto;
    previousTerm: InsurancePolicyTermDto | null;
    gapDays: number;
    renewalType: InsuranceRenewalType;
    deduplicated: boolean;
  }> {
    const today = options.todayOverride || getIndiaBusinessDateString();

    try {
      return await executeTransaction(async (tx) => {
        const polRes = await tx.query(
          `SELECT
             id, user_id AS "userId", status, is_active AS "isActive",
             current_term_id AS "currentTermId",
             sum_insured::text AS "sumInsured", premium_amount::text AS "premiumAmount",
             premium_frequency AS "premiumFrequency"
           FROM insurance_policies
           WHERE id = $1 AND user_id = $2
           FOR UPDATE`,
          [policyId, userId]
        );
        if (polRes.rows.length === 0) {
          throw new ApiError(404, 'Insurance policy not found.', {
            code: 'POLICY_NOT_FOUND',
            expose: true,
          });
        }
        const existingPolicy = polRes.rows[0];

        const nextSumInsured =
          data.sumInsured !== undefined ? formatMoney2(data.sumInsured) : formatMoney2(existingPolicy.sumInsured);
        const nextPremiumAmount =
          data.premiumAmount !== undefined
            ? formatMoney2(data.premiumAmount)
            : formatMoney2(existingPolicy.premiumAmount);
        const nextPremiumFrequency = (data.premiumFrequency ??
          existingPolicy.premiumFrequency) as InsurancePremiumFrequency;
        const normalizedIdemKey = data.idempotencyKey ? data.idempotencyKey.trim() : null;

        const requestFingerprint = sha256Hex({
          policyId,
          startDate: data.startDate,
          endDate: data.endDate,
          renewalDate: data.renewalDate,
          sumInsured: nextSumInsured,
          premiumAmount: nextPremiumAmount,
          premiumFrequency: nextPremiumFrequency,
          reinstateLapsed: Boolean(data.reinstateLapsed),
        });

        // Idempotent replay check before status/overlap checks so retries always replay cleanly
        if (normalizedIdemKey) {
          const existingIdem = await tx.query(
            `SELECT id, policy_id AS "policyId", term_number AS "termNumber", request_fingerprint AS "requestFingerprint"
             FROM insurance_policy_terms
             WHERE user_id = $1 AND idempotency_key = $2`,
            [userId, normalizedIdemKey]
          );
          if (existingIdem.rows.length > 0) {
            const match = existingIdem.rows[0];
            if (match.policyId !== policyId || match.requestFingerprint !== requestFingerprint) {
              throw new ApiError(409, 'Idempotency key was already used with different renewal details.', {
                code: 'IDEMPOTENCY_KEY_CONFLICT',
                expose: true,
              });
            }
            const termsRows = await this.fetchPolicyTermsWithPayments(tx, userId, policyId, 'ASC');
            const mappedTerms = mapTermRowsWithGaps(termsRows);
            const newTerm = mappedTerms.find((t) => t.id === match.id)!;
            const previousTerm =
              mappedTerms.find((t) => t.termNumber === newTerm.termNumber - 1) ?? null;
            const gapDays = newTerm.gapDaysFromPreviousTerm ?? 0;
            const renewalType: InsuranceRenewalType = data.reinstateLapsed
              ? 'REINSTATEMENT'
              : gapDays > 0
                ? 'GAP'
                : previousTerm && today <= previousTerm.endDate
                  ? 'EARLY'
                  : 'CONTIGUOUS';
            const policy = (await this.fetchPolicyAggById(tx, userId, policyId, today))!;
            return {
              policy,
              newTerm,
              previousTerm,
              gapDays,
              renewalType,
              deduplicated: true,
            };
          }
        }

        // Status eligibility rules
        if (!existingPolicy.isActive || existingPolicy.status === 'ARCHIVED') {
          throw new ApiError(409, 'Archived policies cannot be renewed. Restore the policy first.', {
            code: 'INVALID_RENEWAL_STATE',
            expose: true,
          });
        }
        if (existingPolicy.status === 'CANCELLED') {
          throw new ApiError(409, 'Cancelled policies cannot be renewed.', {
            code: 'INVALID_RENEWAL_STATE',
            expose: true,
          });
        }
        if (existingPolicy.status === 'LAPSED' && !data.reinstateLapsed) {
          throw new ApiError(
            409,
            'Lapsed policies require explicit reinstatement confirmation (reinstateLapsed: true) to renew.',
            {
              code: 'INVALID_RENEWAL_STATE',
              expose: true,
            }
          );
        }

        // Load current active term + max term number
        const currentTermRes = await tx.query(
          `SELECT
             id, user_id AS "userId", policy_id AS "policyId", term_number AS "termNumber",
             start_date::text AS "startDate", end_date::text AS "endDate", renewal_date::text AS "renewalDate",
             sum_insured::text AS "sumInsured", premium_amount::text AS "premiumAmount",
             premium_frequency AS "premiumFrequency", term_status AS "termStatus",
             renewed_at AS "renewedAt", notes, created_at AS "createdAt", updated_at AS "updatedAt"
           FROM insurance_policy_terms
           WHERE policy_id = $1 AND user_id = $2 AND term_status = 'ACTIVE'
           FOR UPDATE`,
          [policyId, userId]
        );
        if (currentTermRes.rows.length === 0) {
          throw new ApiError(409, 'Policy does not have an active term to renew.', {
            code: 'INVALID_RENEWAL_STATE',
            expose: true,
          });
        }
        const prevTermRow = currentTermRes.rows[0] as RawTermRow;

        // Strict non-overlap rule: new term start date MUST be strictly after current term end date
        if (data.startDate <= prevTermRow.endDate) {
          throw new ApiError(
            409,
            `Renewal start date (${data.startDate}) must be strictly after the current term end date (${prevTermRow.endDate}) to prevent overlapping coverage periods.`,
            {
              code: 'RENEWAL_DATE_OVERLAP',
              expose: true,
            }
          );
        }

        const gapDays = diffCalendarDays(prevTermRow.endDate, data.startDate) - 1;
        let renewalType: InsuranceRenewalType;
        if (existingPolicy.status === 'LAPSED') {
          renewalType = 'REINSTATEMENT';
        } else if (gapDays > 0) {
          renewalType = 'GAP';
        } else if (today <= prevTermRow.endDate) {
          renewalType = 'EARLY';
        } else {
          renewalType = 'CONTIGUOUS';
        }

        const maxNumRes = await tx.query(
          `SELECT COALESCE(MAX(term_number), 0)::int AS max_num
           FROM insurance_policy_terms
           WHERE policy_id = $1 AND user_id = $2`,
          [policyId, userId]
        );
        const nextTermNumber = Number(maxNumRes.rows[0]?.max_num || prevTermRow.termNumber) + 1;

        // 1. Close previous current term as RENEWED (original dates/amounts preserved untouched)
        await tx.query(
          `UPDATE insurance_policy_terms
           SET term_status = 'RENEWED', renewed_at = NOW(), updated_at = NOW()
           WHERE id = $1 AND policy_id = $2 AND user_id = $3`,
          [prevTermRow.id, policyId, userId]
        );

        // 2. Insert new ACTIVE term
        const insertedTermRes = await tx.query(
          `INSERT INTO insurance_policy_terms (
             user_id, policy_id, term_number,
             start_date, end_date, renewal_date,
             sum_insured, premium_amount, premium_frequency,
             term_status, idempotency_key, request_fingerprint, notes
           ) VALUES (
             $1, $2, $3,
             $4::date, $5::date, $6::date,
             $7, $8, $9,
             'ACTIVE', $10, $11, $12
           )
           RETURNING id`,
          [
            userId,
            policyId,
            nextTermNumber,
            data.startDate,
            data.endDate,
            data.renewalDate,
            nextSumInsured,
            nextPremiumAmount,
            nextPremiumFrequency,
            normalizedIdemKey,
            requestFingerprint,
            data.notes ?? null,
          ]
        );
        const newTermId = insertedTermRes.rows[0].id as string;

        // 3. Update parent policy current_term_id & mirrored current-term fields atomically
        const nextPolicyStatus = existingPolicy.status === 'LAPSED' ? 'ACTIVE' : existingPolicy.status;
        await tx.query(
          `UPDATE insurance_policies
           SET
             current_term_id = $1,
             start_date = $2::date,
             end_date = $3::date,
             renewal_date = $4::date,
             sum_insured = $5,
             premium_amount = $6,
             premium_frequency = $7,
             status = $8,
             updated_at = NOW()
           WHERE id = $9 AND user_id = $10`,
          [
            newTermId,
            data.startDate,
            data.endDate,
            data.renewalDate,
            nextSumInsured,
            nextPremiumAmount,
            nextPremiumFrequency,
            nextPolicyStatus,
            policyId,
            userId,
          ]
        );

        const allTermsRows = await this.fetchPolicyTermsWithPayments(tx, userId, policyId, 'ASC');
        const mappedTerms = mapTermRowsWithGaps(allTermsRows);
        const newTerm = mappedTerms.find((t) => t.id === newTermId)!;
        const previousTerm = mappedTerms.find((t) => t.id === prevTermRow.id) ?? null;
        const policy = (await this.fetchPolicyAggById(tx, userId, policyId, today))!;

        return {
          policy,
          newTerm,
          previousTerm,
          gapDays,
          renewalType,
          deduplicated: false,
        };
      });
    } catch (err) {
      if (err instanceof ApiError) throw err;
      mapKnownDbConstraintError(err);
    }
  }

  // ==========================================================================
  // 8. ARCHIVE, RESTORE & SAFE DELETE
  // ==========================================================================
  static async archivePolicy(
    userId: string,
    policyId: string,
    options: { todayOverride?: string } = {}
  ): Promise<InsurancePolicyDto> {
    const today = options.todayOverride || getIndiaBusinessDateString();

    return await executeTransaction(async (tx) => {
      const polRes = await tx.query(
        `SELECT id, status, is_active AS "isActive"
         FROM insurance_policies
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [policyId, userId]
      );
      if (polRes.rows.length === 0) {
        throw new ApiError(404, 'Insurance policy not found.', {
          code: 'POLICY_NOT_FOUND',
          expose: true,
        });
      }
      const existing = polRes.rows[0];
      if (!existing.isActive || existing.status === 'ARCHIVED') {
        throw new ApiError(409, 'Insurance policy is already archived.', {
          code: 'INVALID_POLICY_STATE',
          expose: true,
        });
      }

      await tx.query(
        `UPDATE insurance_policies
         SET
           archived_from_status = status,
           status = 'ARCHIVED',
           is_active = FALSE,
           archived_at = NOW(),
           updated_at = NOW()
         WHERE id = $1 AND user_id = $2`,
        [policyId, userId]
      );

      return (await this.fetchPolicyAggById(tx, userId, policyId, today))!;
    });
  }

  static async restorePolicy(
    userId: string,
    policyId: string,
    options: { todayOverride?: string } = {}
  ): Promise<InsurancePolicyDto> {
    const today = options.todayOverride || getIndiaBusinessDateString();

    try {
      return await executeTransaction(async (tx) => {
        const polRes = await tx.query(
          `SELECT id, policy_number AS "policyNumber", status, archived_from_status AS "archivedFromStatus", is_active AS "isActive"
           FROM insurance_policies
           WHERE id = $1 AND user_id = $2
           FOR UPDATE`,
          [policyId, userId]
        );
        if (polRes.rows.length === 0) {
          throw new ApiError(404, 'Insurance policy not found.', {
            code: 'POLICY_NOT_FOUND',
            expose: true,
          });
        }
        const existing = polRes.rows[0];
        if (existing.isActive && existing.status !== 'ARCHIVED') {
          throw new ApiError(409, 'Insurance policy is not archived.', {
            code: 'INVALID_POLICY_STATE',
            expose: true,
          });
        }

        // Verify policy number does not clash with an active policy before restoring
        const dupRes = await tx.query(
          `SELECT id FROM insurance_policies
           WHERE user_id = $1
             AND is_active = TRUE
             AND id <> $2
             AND LOWER(BTRIM(policy_number, E' \t\n\r')) = LOWER($3)`,
          [userId, policyId, existing.policyNumber.trim()]
        );
        if (dupRes.rows.length > 0) {
          throw new ApiError(
            409,
            'Cannot restore policy because another active policy already uses this policy number.',
            {
              code: 'DUPLICATE_POLICY_NUMBER',
              expose: true,
            }
          );
        }

        const restoredStatus = existing.archivedFromStatus || 'ACTIVE';
        await tx.query(
          `UPDATE insurance_policies
           SET
             status = $1,
             is_active = TRUE,
             archived_from_status = NULL,
             archived_at = NULL,
             updated_at = NOW()
           WHERE id = $2 AND user_id = $3`,
          [restoredStatus, policyId, userId]
        );

        return (await this.fetchPolicyAggById(tx, userId, policyId, today))!;
      });
    } catch (err) {
      if (err instanceof ApiError) throw err;
      mapKnownDbConstraintError(err);
    }
  }

  static async deletePolicy(
    userId: string,
    policyId: string,
    mode: 'auto' | 'archive' | 'delete' = 'auto',
    options: { todayOverride?: string } = {}
  ): Promise<{
    action: 'ARCHIVED' | 'DELETED';
    message: string;
    policy?: InsurancePolicyDto;
  }> {
    const today = options.todayOverride || getIndiaBusinessDateString();

    try {
      return await executeTransaction(async (tx) => {
        const polRes = await tx.query(
          `SELECT id, status, is_active AS "isActive"
           FROM insurance_policies
           WHERE id = $1 AND user_id = $2
           FOR UPDATE`,
          [policyId, userId]
        );
        if (polRes.rows.length === 0) {
          throw new ApiError(404, 'Insurance policy not found.', {
            code: 'POLICY_NOT_FOUND',
            expose: true,
          });
        }
        const existing = polRes.rows[0];

        const [payRes, termRes, amendRes] = await Promise.all([
          tx.query(
            `SELECT COUNT(*)::int AS count FROM insurance_premium_payments WHERE policy_id = $1 AND user_id = $2`,
            [policyId, userId]
          ),
          tx.query(
            `SELECT COUNT(*)::int AS count FROM insurance_policy_terms WHERE policy_id = $1 AND user_id = $2`,
            [policyId, userId]
          ),
          tx.query(
            `SELECT COUNT(*)::int AS count FROM insurance_policy_term_amendments WHERE policy_id = $1 AND user_id = $2`,
            [policyId, userId]
          ),
        ]);

        const paymentCount = Number(payRes.rows[0]?.count || 0);
        const termCount = Number(termRes.rows[0]?.count || 0);
        const amendmentCount = Number(amendRes.rows[0]?.count || 0);
        const hasProtectedHistory = paymentCount > 0 || termCount > 1 || amendmentCount > 0;

        if (mode === 'delete' && hasProtectedHistory) {
          throw new ApiError(
            409,
            'Policies with recorded payments, renewed terms, or term amendments cannot be permanently deleted. Archive the policy instead to preserve historical records.',
            {
              code: 'POLICY_HAS_HISTORY',
              expose: true,
            }
          );
        }

        if (mode === 'archive' || hasProtectedHistory) {
          if (!existing.isActive || existing.status === 'ARCHIVED') {
            const archived = (await this.fetchPolicyAggById(tx, userId, policyId, today))!;
            return {
              action: 'ARCHIVED',
              message: 'Insurance policy is already archived to preserve historical records.',
              policy: archived,
            };
          }

          await tx.query(
            `UPDATE insurance_policies
             SET
               archived_from_status = status,
               status = 'ARCHIVED',
               is_active = FALSE,
               archived_at = NOW(),
               updated_at = NOW()
             WHERE id = $1 AND user_id = $2`,
            [policyId, userId]
          );

          const archived = (await this.fetchPolicyAggById(tx, userId, policyId, today))!;
          return {
            action: 'ARCHIVED',
            message: hasProtectedHistory
              ? 'Policy has historical records and has been archived to preserve history.'
              : 'Insurance policy archived successfully.',
            policy: archived,
          };
        }

        // Approved 3-step transactional unused-policy permanent deletion (0 payments, 1 term, 0 amendments)
        await tx.query(
          `UPDATE insurance_policies SET current_term_id = NULL WHERE id = $1 AND user_id = $2`,
          [policyId, userId]
        );
        await tx.query(
          `DELETE FROM insurance_policy_terms WHERE policy_id = $1 AND user_id = $2`,
          [policyId, userId]
        );
        await tx.query(
          `DELETE FROM insurance_policies WHERE id = $1 AND user_id = $2`,
          [policyId, userId]
        );

        return {
          action: 'DELETED',
          message: 'Unused insurance policy permanently deleted.',
        };
      });
    } catch (err) {
      if (err instanceof ApiError) throw err;
      mapKnownDbConstraintError(err);
    }
  }

  // ==========================================================================
  // 9. PREMIUM PAYMENTS (LIST & RECORD — NEVER MUTATES POLICY/TERM DATES)
  // ==========================================================================
  static async assertPolicyOwnership(userId: string, policyId: string): Promise<void> {
    const client = await getRawPgClient();
    const res = await client.query(
      `SELECT id FROM insurance_policies WHERE id = $1 AND user_id = $2`,
      [policyId, userId]
    );
    if (res.rows.length === 0) {
      throw new ApiError(404, 'Insurance policy not found.', {
        code: 'POLICY_NOT_FOUND',
        expose: true,
      });
    }
  }

  static async listPayments(
    userId: string,
    query: {
      policyId?: string;
      policyTermId?: string;
      paymentMethod?: InsurancePaymentMethod;
      startDate?: string;
      endDate?: string;
      page?: number;
      limit?: number;
    } = {}
  ): Promise<PaginatedResult<InsurancePremiumPaymentDto>> {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const offset = (page - 1) * limit;
    const client = await getRawPgClient();

    const conditions: string[] = ['pay.user_id = $1'];
    const params: unknown[] = [userId];

    if (query.policyId) {
      params.push(query.policyId);
      conditions.push(`pay.policy_id = $${params.length}`);
    }
    if (query.policyTermId) {
      params.push(query.policyTermId);
      conditions.push(`pay.policy_term_id = $${params.length}`);
    }
    if (query.paymentMethod) {
      params.push(query.paymentMethod);
      conditions.push(`pay.payment_method = $${params.length}`);
    }
    if (query.startDate) {
      params.push(query.startDate);
      conditions.push(`pay.payment_date >= $${params.length}::date`);
    }
    if (query.endDate) {
      params.push(query.endDate);
      conditions.push(`pay.payment_date <= $${params.length}::date`);
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;

    const countRes = await client.query(
      `SELECT COUNT(*)::int AS total FROM insurance_premium_payments pay ${whereClause}`,
      params
    );
    const total = Number(countRes.rows[0]?.total || 0);

    const listParams = [...params, limit, offset];
    const listRes = await client.query(
      `SELECT
         pay.id,
         pay.user_id AS "userId",
         pay.policy_id AS "policyId",
         pay.policy_term_id AS "policyTermId",
         p.policy_name AS "policyName",
         p.provider,
         p.policy_number AS "policyNumber",
         p.policy_type AS "policyType",
         t.term_number AS "termNumber",
         pay.payment_date::text AS "paymentDate",
         pay.amount_paid::text AS "amountPaid",
         pay.payment_method AS "paymentMethod",
         pay.reference_number AS "referenceNumber",
         pay.billing_period_start::text AS "billingPeriodStart",
         pay.billing_period_end::text AS "billingPeriodEnd",
         pay.notes,
         pay.created_at AS "createdAt",
         pay.updated_at AS "updatedAt"
       FROM insurance_premium_payments pay
       JOIN insurance_policies p ON p.id = pay.policy_id AND p.user_id = pay.user_id
       JOIN insurance_policy_terms t ON t.id = pay.policy_term_id AND t.policy_id = pay.policy_id AND t.user_id = pay.user_id
       ${whereClause}
       ORDER BY pay.payment_date DESC, pay.created_at DESC
       LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
      listParams
    );

    return {
      items: (listRes.rows as RawPaymentRow[]).map(mapPaymentRow),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  static async recordPayment(
    userId: string,
    policyId: string,
    data: {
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
  ): Promise<{ payment: InsurancePremiumPaymentDto; deduplicated: boolean }> {
    const amountPaid = formatMoney2(data.amountPaid);
    const normalizedRef = data.referenceNumber ? data.referenceNumber.trim() : null;
    const normalizedIdemKey = data.idempotencyKey ? data.idempotencyKey.trim() : null;

    try {
      return await executeTransaction(async (tx) => {
        const polRes = await tx.query(
          `SELECT
             id, policy_name AS "policyName", provider, policy_number AS "policyNumber",
             policy_type AS "policyType", status, is_active AS "isActive", current_term_id AS "currentTermId"
           FROM insurance_policies
           WHERE id = $1 AND user_id = $2
           FOR UPDATE`,
          [policyId, userId]
        );
        if (polRes.rows.length === 0) {
          throw new ApiError(404, 'Insurance policy not found.', {
            code: 'POLICY_NOT_FOUND',
            expose: true,
          });
        }
        const policyRow = polRes.rows[0];
        if (!policyRow.isActive || policyRow.status === 'ARCHIVED') {
          throw new ApiError(409, 'Cannot record a payment for an archived policy. Restore the policy first.', {
            code: 'INVALID_POLICY_STATE',
            expose: true,
          });
        }

        // Resolve target term (explicit current/historical term OR policy's current_term_id)
        const targetTermId = data.policyTermId || policyRow.currentTermId;
        if (!targetTermId) {
          throw new ApiError(409, 'Policy does not have an active term for recording payments.', {
            code: 'INVALID_POLICY_STATE',
            expose: true,
          });
        }

        const termCheck = await tx.query(
          `SELECT id, term_number AS "termNumber"
           FROM insurance_policy_terms
           WHERE id = $1 AND policy_id = $2 AND user_id = $3`,
          [targetTermId, policyId, userId]
        );
        if (termCheck.rows.length === 0) {
          throw new ApiError(404, 'Specified policy term was not found for this insurance policy.', {
            code: 'TERM_NOT_FOUND',
            expose: true,
          });
        }
        const termNumber = Number(termCheck.rows[0].termNumber);

        const requestFingerprint = sha256Hex({
          policyId,
          policyTermId: targetTermId,
          paymentDate: data.paymentDate,
          amountPaid,
          paymentMethod: data.paymentMethod,
          referenceNumber: normalizedRef ? normalizedRef.toLowerCase() : null,
          billingPeriodStart: data.billingPeriodStart ?? null,
          billingPeriodEnd: data.billingPeriodEnd ?? null,
        });

        // 1. Safe idempotency key check
        if (normalizedIdemKey) {
          const existingIdemRes = await tx.query(
            `SELECT
               pay.id, pay.user_id AS "userId", pay.policy_id AS "policyId", pay.policy_term_id AS "policyTermId",
               pay.payment_date::text AS "paymentDate", pay.amount_paid::text AS "amountPaid",
               pay.payment_method AS "paymentMethod", pay.reference_number AS "referenceNumber",
               pay.request_fingerprint AS "requestFingerprint",
               pay.billing_period_start::text AS "billingPeriodStart", pay.billing_period_end::text AS "billingPeriodEnd",
               pay.notes, pay.created_at AS "createdAt", pay.updated_at AS "updatedAt",
               t.term_number AS "termNumber"
             FROM insurance_premium_payments pay
             JOIN insurance_policy_terms t ON t.id = pay.policy_term_id AND t.policy_id = pay.policy_id AND t.user_id = pay.user_id
             WHERE pay.user_id = $1 AND pay.idempotency_key = $2`,
            [userId, normalizedIdemKey]
          );
          if (existingIdemRes.rows.length > 0) {
            const existingPay = existingIdemRes.rows[0] as RawPaymentRow;
            if (existingPay.policyId !== policyId || existingPay.requestFingerprint !== requestFingerprint) {
              throw new ApiError(409, 'Idempotency key was already used with different payment details.', {
                code: 'IDEMPOTENCY_KEY_CONFLICT',
                expose: true,
              });
            }
            return {
              payment: mapPaymentRow({
                ...existingPay,
                policyName: policyRow.policyName,
                provider: policyRow.provider,
                policyNumber: policyRow.policyNumber,
                policyType: policyRow.policyType,
              }),
              deduplicated: true,
            };
          }
        }

        // 2. Reference-number uniqueness check (non-empty only; case-insensitive & trimmed)
        if (normalizedRef) {
          const dupRefRes = await tx.query(
            `SELECT id FROM insurance_premium_payments
             WHERE user_id = $1
               AND policy_id = $2
               AND reference_number IS NOT NULL
               AND LOWER(BTRIM(reference_number, E' \t\n\r')) = LOWER($3)`,
            [userId, policyId, normalizedRef]
          );
          if (dupRefRes.rows.length > 0) {
            throw new ApiError(409, 'A payment with this reference number is already recorded for this policy.', {
              code: 'DUPLICATE_PAYMENT_REFERENCE',
              expose: true,
            });
          }
        }

        // 3. Insert payment record — NEVER mutates policy/term dates or status
        const insertRes = await tx.query(
          `INSERT INTO insurance_premium_payments (
             user_id, policy_id, policy_term_id,
             payment_date, amount_paid, payment_method,
             reference_number, idempotency_key, request_fingerprint,
             billing_period_start, billing_period_end, notes
           ) VALUES (
             $1, $2, $3,
             $4::date, $5, $6,
             $7, $8, $9,
             $10::date, $11::date, $12
           )
           RETURNING
             id, user_id AS "userId", policy_id AS "policyId", policy_term_id AS "policyTermId",
             payment_date::text AS "paymentDate", amount_paid::text AS "amountPaid",
             payment_method AS "paymentMethod", reference_number AS "referenceNumber",
             billing_period_start::text AS "billingPeriodStart", billing_period_end::text AS "billingPeriodEnd",
             notes, created_at AS "createdAt", updated_at AS "updatedAt"`,
          [
            userId,
            policyId,
            targetTermId,
            data.paymentDate,
            amountPaid,
            data.paymentMethod,
            normalizedRef,
            normalizedIdemKey,
            requestFingerprint,
            data.billingPeriodStart ?? null,
            data.billingPeriodEnd ?? null,
            data.notes ?? null,
          ]
        );

        return {
          payment: mapPaymentRow({
            ...(insertRes.rows[0] as RawPaymentRow),
            policyName: policyRow.policyName,
            provider: policyRow.provider,
            policyNumber: policyRow.policyNumber,
            policyType: policyRow.policyType,
            termNumber,
          }),
          deduplicated: false,
        };
      });
    } catch (err) {
      if (err instanceof ApiError) throw err;
      mapKnownDbConstraintError(err);
    }
  }

  // ==========================================================================
  // 10. RENEWALS VIEW (BASED STRICTLY ON POLICY RENEWAL_DATE & END_DATE)
  // ==========================================================================
  static async getRenewals(
    userId: string,
    options: { windowDays?: number; todayOverride?: string } = {}
  ): Promise<InsuranceRenewalsDto> {
    const windowDays = Math.min(365, Math.max(1, options.windowDays ?? 30));
    const today = options.todayOverride || getIndiaBusinessDateString();
    const client = await getRawPgClient();

    const res = await client.query(
      `${POLICY_AGG_SELECT}
       WHERE p.user_id = $1 AND p.is_active = TRUE
       ORDER BY p.renewal_date ASC, p.end_date ASC`,
      [userId]
    );

    const upcomingRenewals: InsurancePolicyDto[] = [];
    const overdueRenewals: InsurancePolicyDto[] = [];
    const expiredPolicies: InsurancePolicyDto[] = [];
    const lapsedPolicies: InsurancePolicyDto[] = [];

    for (const row of res.rows as RawPolicyAggRow[]) {
      const policy = mapPolicyRow(row, today, windowDays);
      if (policy.effectiveStatus === 'ACTIVE') {
        if (policy.renewalStatus === 'UPCOMING') {
          upcomingRenewals.push(policy);
        } else if (policy.renewalStatus === 'RENEWAL_OVERDUE') {
          overdueRenewals.push(policy);
        }
      } else if (policy.effectiveStatus === 'EXPIRED') {
        expiredPolicies.push(policy);
      } else if (policy.effectiveStatus === 'LAPSED') {
        lapsedPolicies.push(policy);
      }
    }

    upcomingRenewals.sort((a, b) => a.renewalDate.localeCompare(b.renewalDate));
    overdueRenewals.sort((a, b) => a.renewalDate.localeCompare(b.renewalDate));
    expiredPolicies.sort((a, b) => b.endDate.localeCompare(a.endDate));
    lapsedPolicies.sort((a, b) => a.renewalDate.localeCompare(b.renewalDate));

    return {
      asOfDate: today,
      windowDays,
      upcomingRenewals,
      overdueRenewals,
      expiredPolicies,
      lapsedPolicies,
    };
  }
}

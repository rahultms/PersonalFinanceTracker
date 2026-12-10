import React from 'react';
import {
  InsuranceDashboardData,
  InsuranceEffectiveStatus,
  InsurancePaymentMethod,
  InsurancePolicy,
  InsurancePolicyType,
  InsurancePremiumFrequency,
  InsuranceRenewalStatus,
  InsuranceStoredStatus,
} from '../../../types/index.ts';
import { formatCurrency } from '../../../utils/formatters.ts';
import { Card, CardHeader, CardTitle, CardDescription } from '../../../components/common/Card.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Badge, BadgeVariant } from '../../../components/common/Badge.tsx';
import {
  ShieldCheck,
  CalendarClock,
  AlertTriangle,
  RefreshCw,
  Receipt,
  ArrowRight,
  Plus,
} from 'lucide-react';

// ============================================================================
// SHARED INSURANCE DISPLAY CONSTANTS & PURE HELPERS
// ============================================================================

export const INSURANCE_POLICY_TYPE_OPTIONS: Array<{ value: InsurancePolicyType; label: string }> = [
  { value: 'HEALTH', label: 'Health Insurance' },
  { value: 'LIFE', label: 'Life Insurance' },
  { value: 'TERM', label: 'Term Life' },
  { value: 'VEHICLE', label: 'Vehicle / Motor' },
  { value: 'HOME', label: 'Home & Property' },
  { value: 'OTHER', label: 'Other Insurance' },
];

export const INSURANCE_POLICY_TYPE_LABELS: Record<InsurancePolicyType, string> = {
  HEALTH: 'Health',
  LIFE: 'Life',
  TERM: 'Term Life',
  VEHICLE: 'Vehicle',
  HOME: 'Home',
  OTHER: 'Other',
};

export const INSURANCE_FREQUENCY_OPTIONS: Array<{ value: InsurancePremiumFrequency; label: string }> = [
  { value: 'MONTHLY', label: 'Monthly' },
  { value: 'QUARTERLY', label: 'Quarterly' },
  { value: 'HALF_YEARLY', label: 'Half-Yearly' },
  { value: 'ANNUAL', label: 'Annual' },
  { value: 'SINGLE', label: 'Single Premium' },
];

export const INSURANCE_FREQUENCY_LABELS: Record<InsurancePremiumFrequency, string> = {
  MONTHLY: 'Monthly',
  QUARTERLY: 'Quarterly',
  HALF_YEARLY: 'Half-Yearly',
  ANNUAL: 'Annual',
  SINGLE: 'Single',
};

export const INSURANCE_PAYMENT_METHOD_OPTIONS: Array<{
  value: InsurancePaymentMethod;
  label: string;
}> = [
  { value: 'UPI', label: 'UPI' },
  { value: 'NET_BANKING', label: 'Net Banking' },
  { value: 'CREDIT_CARD', label: 'Credit Card' },
  { value: 'DEBIT_CARD', label: 'Debit Card' },
  { value: 'AUTO_DEBIT', label: 'Auto Debit / NACH' },
  { value: 'BANK_TRANSFER', label: 'Bank Transfer (NEFT / IMPS)' },
  { value: 'CHEQUE', label: 'Cheque' },
  { value: 'CASH', label: 'Cash' },
  { value: 'OTHER', label: 'Other' },
];

export const INSURANCE_PAYMENT_METHOD_LABELS: Record<InsurancePaymentMethod, string> = {
  UPI: 'UPI',
  NET_BANKING: 'Net Banking',
  CREDIT_CARD: 'Credit Card',
  DEBIT_CARD: 'Debit Card',
  AUTO_DEBIT: 'Auto Debit',
  BANK_TRANSFER: 'Bank Transfer',
  CHEQUE: 'Cheque',
  CASH: 'Cash',
  OTHER: 'Other',
};

export const INSURANCE_MANUAL_STATUS_OPTIONS: Array<{
  value: 'ACTIVE' | 'LAPSED' | 'CANCELLED';
  label: string;
}> = [
  { value: 'ACTIVE', label: 'Active' },
  { value: 'LAPSED', label: 'Lapsed' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

/**
 * Formats a YYYY-MM-DD calendar date strictly in UTC so the day never shifts
 * across browser timezones.
 */
export function formatCalendarDate(isoDate: string | null | undefined): string {
  if (!isoDate) return '—';
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return isoDate;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  const utcDate = new Date(Date.UTC(year, month - 1, day));
  if (Number.isNaN(utcDate.getTime())) return isoDate;
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(utcDate);
}

/**
 * Adds deltaDays to a YYYY-MM-DD date string using pure UTC calendar math.
 */
export function addCalendarDays(isoDate: string, deltaDays: number): string {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return isoDate;
  const y = Number.parseInt(match[1], 10);
  const m = Number.parseInt(match[2], 10);
  const d = Number.parseInt(match[3], 10);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Returns today's calendar date in YYYY-MM-DD (Asia/Kolkata aligned when supported).
 */
export function getTodayIsoDate(): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // Fallback to local UTC ISO date
  }
  return new Date().toISOString().slice(0, 10);
}

/**
 * Generates a unique idempotency key for payment or renewal submissions.
 */
export function generateIdempotencyKey(prefix: 'pay' | 'renew'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

export function getEffectiveStatusBadge(status: InsuranceEffectiveStatus): {
  label: string;
  variant: BadgeVariant;
} {
  switch (status) {
    case 'ACTIVE':
      return { label: 'Active', variant: 'success' };
    case 'EXPIRED':
      return { label: 'Expired', variant: 'danger' };
    case 'LAPSED':
      return { label: 'Lapsed', variant: 'warning' };
    case 'CANCELLED':
      return { label: 'Cancelled', variant: 'secondary' };
    case 'ARCHIVED':
      return { label: 'Archived', variant: 'slate' };
    default:
      return { label: status, variant: 'slate' };
  }
}

export function getStoredStatusLabel(status: InsuranceStoredStatus): string {
  switch (status) {
    case 'ACTIVE':
      return 'Active';
    case 'LAPSED':
      return 'Lapsed';
    case 'CANCELLED':
      return 'Cancelled';
    case 'ARCHIVED':
      return 'Archived';
    default:
      return status;
  }
}

export function getRenewalStatusLabel(status: InsuranceRenewalStatus, daysUntilRenewal: number): string {
  switch (status) {
    case 'UPCOMING':
      return daysUntilRenewal === 0
        ? 'Renewal due today'
        : `Renews in ${daysUntilRenewal}d`;
    case 'RENEWAL_OVERDUE':
      return `Renewal overdue by ${Math.abs(daysUntilRenewal)}d`;
    case 'EXPIRED':
      return 'Term expired';
    case 'LAPSED':
      return 'Lapsed — reinstatement required';
    case 'CURRENT':
      return `Renews in ${daysUntilRenewal}d`;
    case 'NOT_APPLICABLE':
    default:
      return 'Not applicable';
  }
}

/**
 * Maps backend HTTP status codes & domain error codes into clear user-facing copy.
 */
export function formatInsuranceApiError(err: unknown, fallback: string): string {
  if (!err || typeof err !== 'object') return fallback;
  const e = err as { status?: number; code?: string; message?: string };

  if (e.status === 401) {
    return 'Your session has expired. Please sign in again to continue.';
  }
  if (e.status === 403 && e.code === 'CSRF_INVALID') {
    return 'Security verification failed. Please refresh the page and try again.';
  }
  if (e.status === 404) {
    return e.message || 'The requested policy or term could not be found.';
  }
  if (e.status === 409) {
    switch (e.code) {
      case 'TERM_LOCKED_AFTER_PAYMENTS':
        return (
          e.message ||
          'Coverage and financial terms are locked because payments already exist on the current term. Use Amend Current Term instead.'
        );
      case 'DUPLICATE_POLICY_NUMBER':
        return e.message || 'Another active policy already uses this policy number.';
      case 'DUPLICATE_PAYMENT_REFERENCE':
        return e.message || 'A payment with this reference number is already recorded for this policy.';
      case 'IDEMPOTENCY_KEY_CONFLICT':
        return (
          e.message ||
          'This submission key was already used with different values. Please review your form and submit again.'
        );
      case 'RENEWAL_DATE_OVERLAP':
      case 'TERM_DATE_OVERLAP':
        return (
          e.message ||
          'The entered dates overlap an existing policy term. Choose a non-overlapping date range.'
        );
      case 'POLICY_HAS_HISTORY':
        return (
          e.message ||
          'Policies with payment, renewal, or amendment history cannot be permanently deleted. Archive the policy instead.'
        );
      default:
        return e.message || fallback;
    }
  }
  return e.message || fallback;
}

/**
 * Strict client-side eligibility check matching backend `deletePolicy(?mode=delete)`:
 * Only unused policies (<= 1 term, 0 payments, 0 amendments) may be permanently deleted.
 */
export function canPermanentlyDeletePolicy(policy: InsurancePolicy): boolean {
  return policy.paymentCount === 0 && policy.termCount <= 1 && policy.amendmentCount === 0;
}

// ============================================================================
// DASHBOARD SECTION COMPONENT
// ============================================================================

interface InsuranceDashboardSectionProps {
  dashboard: InsuranceDashboardData | null;
  isLoading: boolean;
  error: string | null;
  currency: string;
  renewalWindowDays: number;
  onChangeRenewalWindow: (days: number) => void;
  onRetry: () => void;
  onViewPolicy: (policyId: string) => void;
  onRenewPolicy: (policy: InsurancePolicy) => void;
  onNavigateTab: (tab: 'policies' | 'renewals' | 'payments') => void;
  onCreatePolicy: () => void;
}

export const InsuranceDashboardSection: React.FC<InsuranceDashboardSectionProps> = ({
  dashboard,
  isLoading,
  error,
  currency,
  renewalWindowDays,
  onChangeRenewalWindow,
  onRetry,
  onViewPolicy,
  onRenewPolicy,
  onNavigateTab,
  onCreatePolicy,
}) => {
  if (isLoading && !dashboard) {
    return (
      <div className="space-y-6" aria-busy="true" aria-label="Loading insurance summary">
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((idx) => (
            <Card key={idx} variant="skeleton" padding="md" radius="2xl" className="h-28">
              <div className="h-3 w-28 rounded bg-slate-200 dark:bg-white/[0.08] mb-3" />
              <div className="h-7 w-36 rounded bg-slate-200 dark:bg-white/[0.08] mb-2" />
              <div className="h-3 w-24 rounded bg-slate-200 dark:bg-white/[0.06]" />
            </Card>
          ))}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {[5, 6, 7, 8].map((idx) => (
            <Card key={idx} variant="skeleton" padding="md" radius="2xl" className="h-24">
              <div className="h-3 w-28 rounded bg-slate-200 dark:bg-white/[0.08] mb-3" />
              <div className="h-6 w-20 rounded bg-slate-200 dark:bg-white/[0.08]" />
            </Card>
          ))}
        </div>
      </div>
    );
  }

  if (error && !dashboard) {
    return (
      <Card variant="error" padding="lg" radius="2xl">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-rose-700 dark:text-rose-400">
              Unable to load insurance summary
            </h3>
            <p className="text-sm text-rose-600 dark:text-rose-300">{error}</p>
          </div>
          <Button variant="secondary" size="sm" onClick={onRetry} leftIcon={<RefreshCw className="w-4 h-4" />}>
            Retry
          </Button>
        </div>
      </Card>
    );
  }

  if (!dashboard) return null;

  const currentYear = dashboard.asOfDate ? dashboard.asOfDate.slice(0, 4) : new Date().getFullYear();
  const urgentRenewals = [...dashboard.overdueRenewals, ...dashboard.upcomingRenewals].slice(0, 5);

  const hasAnyPolicies =
    dashboard.totalActivePolicies > 0 ||
    dashboard.expiredPoliciesCount > 0 ||
    dashboard.lapsedPoliciesCount > 0 ||
    dashboard.cancelledPoliciesCount > 0 ||
    dashboard.archivedPoliciesCount > 0;

  return (
    <div className="space-y-6">
      {/* Primary Financial KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <Card variant="default" padding="md" radius="2xl">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Total Sum Insured
          </p>
          <p className="text-2xl font-bold text-slate-900 dark:text-white font-mono tabular-nums mt-1.5">
            {formatCurrency(dashboard.totalSumInsured, currency)}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 tabular-nums">
            Across {dashboard.totalActivePolicies} active{' '}
            {dashboard.totalActivePolicies === 1 ? 'policy' : 'policies'}
          </p>
        </Card>

        <Card variant="default" padding="md" radius="2xl">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Annualized Premium
          </p>
          <p className="text-2xl font-bold text-violet-700 dark:text-violet-400 font-mono tabular-nums mt-1.5">
            {formatCurrency(dashboard.annualizedPremium, currency)}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5">
            Recurring active policies per year
          </p>
        </Card>

        <Card variant="default" padding="md" radius="2xl">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Total Premiums Paid
          </p>
          <p className="text-2xl font-bold text-emerald-700 dark:text-emerald-400 font-mono tabular-nums mt-1.5">
            {formatCurrency(dashboard.totalPaidAllTime, currency)}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5">
            All recorded payments to date
          </p>
        </Card>

        <Card variant="default" padding="md" radius="2xl">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Paid in {currentYear} (YTD)
          </p>
          <p className="text-2xl font-bold text-slate-900 dark:text-white font-mono tabular-nums mt-1.5">
            {formatCurrency(dashboard.totalPaidYtd, currency)}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5">
            As of {formatCalendarDate(dashboard.asOfDate)}
          </p>
        </Card>
      </div>

      {/* Policy Status & Renewal Counts Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card variant="subtle" padding="sm" radius="2xl">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
              Active Policies
            </span>
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />
          </div>
          <p className="text-2xl font-bold text-slate-900 dark:text-white font-mono tabular-nums mt-1">
            {dashboard.totalActivePolicies}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            In-force coverage
          </p>
        </Card>

        <Card variant="subtle" padding="sm" radius="2xl">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
              Upcoming Renewals
            </span>
            <CalendarClock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true" />
          </div>
          <p className="text-2xl font-bold text-slate-900 dark:text-white font-mono tabular-nums mt-1">
            {dashboard.upcomingRenewalsCount}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
            Next {dashboard.renewalWindowDays} days
            {dashboard.overdueRenewalsCount > 0
              ? ` · ${dashboard.overdueRenewalsCount} overdue`
              : ''}
          </p>
        </Card>

        <Card variant="subtle" padding="sm" radius="2xl">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
              Expired Policies
            </span>
            <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" aria-hidden="true" />
          </div>
          <p className="text-2xl font-bold text-rose-600 dark:text-rose-400 font-mono tabular-nums mt-1">
            {dashboard.expiredPoliciesCount}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            End date passed without renewal
          </p>
        </Card>

        <Card variant="subtle" padding="sm" radius="2xl">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
              Lapsed Policies
            </span>
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true" />
          </div>
          <p className="text-2xl font-bold text-amber-600 dark:text-amber-400 font-mono tabular-nums mt-1">
            {dashboard.lapsedPoliciesCount}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            {dashboard.cancelledPoliciesCount > 0 || dashboard.archivedPoliciesCount > 0
              ? `${dashboard.cancelledPoliciesCount} cancelled · ${dashboard.archivedPoliciesCount} archived`
              : 'Require reinstatement to renew'}
          </p>
        </Card>
      </div>

      {/* Coverage Distribution + Renewal & Payment Highlights */}
      {hasAnyPolicies ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          {/* Distribution by Policy Type */}
          <Card variant="default" padding="lg" radius="2xl" className="lg:col-span-5 flex flex-col">
            <CardHeader>
              <div>
                <CardTitle>Coverage by Policy Type</CardTitle>
                <CardDescription>
                  Active sum insured distribution across categories
                </CardDescription>
              </div>
            </CardHeader>

            {dashboard.distributionByType.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center py-8 text-center">
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  No active policies currently contributing to coverage.
                </p>
              </div>
            ) : (
              <div className="space-y-4 flex-1">
                {dashboard.distributionByType.map((item) => (
                  <div key={item.policyType} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-sm">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-medium text-slate-900 dark:text-white truncate">
                          {INSURANCE_POLICY_TYPE_LABELS[item.policyType] || item.policyType}
                        </span>
                        <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                          {item.count} {item.count === 1 ? 'policy' : 'policies'}
                        </span>
                      </div>
                      <div className="text-right shrink-0">
                        <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                          {formatCurrency(item.totalSumInsured, currency)}
                        </span>
                        <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums ml-2">
                          {item.percentage.toFixed(1)}%
                        </span>
                      </div>
                    </div>
                    <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-[#141724] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-violet-600 dark:bg-violet-500 transition-all duration-300"
                        style={{ width: `${Math.min(100, Math.max(2, item.percentage))}%` }}
                      />
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                      Annualized premium: {formatCurrency(item.annualizedPremium, currency)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>

          {/* Policy Renewals Requiring Attention + Recent Payments */}
          <Card variant="default" padding="lg" radius="2xl" className="lg:col-span-7 flex flex-col">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div>
                <CardTitle>Policy Renewal Watch</CardTitle>
                <CardDescription>
                  Policy term renewal deadlines within {renewalWindowDays} days
                </CardDescription>
              </div>

              <div className="flex items-center gap-2">
                <div
                  className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#141724] border border-slate-200 dark:border-white/[0.06]"
                  role="group"
                  aria-label="Renewal window days"
                >
                  {[15, 30, 60, 90].map((days) => (
                    <button
                      key={days}
                      type="button"
                      onClick={() => onChangeRenewalWindow(days)}
                      className={`px-2.5 py-1 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        renewalWindowDays === days
                          ? 'bg-white dark:bg-[#0F1118] text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {days}d
                    </button>
                  ))}
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => onNavigateTab('renewals')}
                  rightIcon={<ArrowRight className="w-3.5 h-3.5" />}
                >
                  All Renewals
                </Button>
              </div>
            </div>

            {urgentRenewals.length === 0 ? (
              <div className="py-6 text-center border-y border-slate-200/80 dark:border-white/[0.06]">
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  No active policy renewals due within the next {renewalWindowDays} days.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-200/80 dark:divide-white/[0.06] border-y border-slate-200/80 dark:border-white/[0.06]">
                {urgentRenewals.map((policy) => {
                  const isOverdue = policy.renewalStatus === 'RENEWAL_OVERDUE';
                  return (
                    <div
                      key={policy.id}
                      className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <button
                            type="button"
                            onClick={() => onViewPolicy(policy.id)}
                            className="text-sm font-semibold text-slate-900 dark:text-white hover:text-violet-600 dark:hover:text-violet-400 transition-colors truncate cursor-pointer text-left"
                          >
                            {policy.policyName}
                          </button>
                          <Badge variant={isOverdue ? 'danger' : 'warning'} size="sm">
                            {isOverdue ? 'Renewal Overdue' : 'Upcoming'}
                          </Badge>
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                          {policy.provider} · {policy.policyNumber} · Renew by{' '}
                          <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                            {formatCalendarDate(policy.renewalDate)}
                          </span>
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300 mr-1">
                          {formatCurrency(policy.premiumAmount, currency)}
                        </span>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => onRenewPolicy(policy)}
                        >
                          Renew
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Recent Premium Payments Compact Strip */}
            <div className="mt-5 pt-1">
              <div className="flex items-center justify-between gap-2 mb-3">
                <div className="flex items-center gap-2">
                  <Receipt className="w-4 h-4 text-slate-500 dark:text-slate-400" aria-hidden="true" />
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Recent Payments
                  </h4>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => onNavigateTab('payments')}
                  rightIcon={<ArrowRight className="w-3.5 h-3.5" />}
                >
                  Payment Ledger
                </Button>
              </div>

              {dashboard.recentPayments.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No premium payments recorded yet.
                </p>
              ) : (
                <div className="divide-y divide-slate-200/70 dark:divide-white/[0.06]">
                  {dashboard.recentPayments.slice(0, 4).map((payment) => (
                    <div
                      key={payment.id}
                      className="py-2.5 flex items-center justify-between gap-3 text-sm"
                    >
                      <div className="min-w-0">
                        <p className="font-medium text-slate-900 dark:text-white truncate">
                          {payment.policyName || 'Policy Payment'}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                          {formatCalendarDate(payment.paymentDate)} ·{' '}
                          {INSURANCE_PAYMENT_METHOD_LABELS[payment.paymentMethod] || payment.paymentMethod}
                          {payment.referenceNumber ? ` · Ref ${payment.referenceNumber}` : ''}
                        </p>
                      </div>
                      <span className="font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400 shrink-0">
                        {formatCurrency(payment.amountPaid, currency)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </Card>
        </div>
      ) : (
        <Card variant="dashed" padding="lg" radius="2xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Start tracking your insurance portfolio
              </h3>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                Add your health, term, life, motor, or home policies to track coverage, policy term history, renewals, and premium payments.
              </p>
            </div>
            <Button onClick={onCreatePolicy} leftIcon={<Plus className="w-4 h-4" />}>
              Add First Policy
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
};

import React from 'react';
import {
  InsurancePaginatedResult,
  InsurancePaymentMethod,
  InsurancePolicy,
  InsurancePremiumPayment,
} from '../../../types/index.ts';
import { formatCurrency } from '../../../utils/formatters.ts';
import { Card } from '../../../components/common/Card.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Select } from '../../../components/common/Select.tsx';
import { Input } from '../../../components/common/Input.tsx';
import { EmptyState } from '../../../components/common/EmptyState.tsx';
import {
  INSURANCE_PAYMENT_METHOD_LABELS,
  INSURANCE_PAYMENT_METHOD_OPTIONS,
  formatCalendarDate,
} from './InsuranceDashboardSection.tsx';
import { Receipt, RefreshCw, Plus, ChevronLeft, ChevronRight, X } from 'lucide-react';

export interface PaymentsFilterState {
  policyId: string;
  paymentMethod: '' | InsurancePaymentMethod;
  startDate: string;
  endDate: string;
  page: number;
}

interface InsurancePaymentsSectionProps {
  paymentsResult: InsurancePaginatedResult<InsurancePremiumPayment> | null;
  policies: InsurancePolicy[];
  filters: PaymentsFilterState;
  isLoading: boolean;
  error: string | null;
  currency: string;
  onChangeFilters: (next: Partial<PaymentsFilterState>) => void;
  onResetFilters: () => void;
  onRetry: () => void;
  onViewPolicy: (policyId: string) => void;
  onRecordPaymentClick: () => void;
}

export const InsurancePaymentsSection: React.FC<InsurancePaymentsSectionProps> = ({
  paymentsResult,
  policies,
  filters,
  isLoading,
  error,
  currency,
  onChangeFilters,
  onResetFilters,
  onRetry,
  onViewPolicy,
  onRecordPaymentClick,
}) => {
  const hasActiveFilters = Boolean(
    filters.policyId || filters.paymentMethod || filters.startDate || filters.endDate
  );

  const dateRangeInvalid = Boolean(
    filters.startDate && filters.endDate && filters.endDate < filters.startDate
  );

  const items = paymentsResult?.items ?? [];
  const total = paymentsResult?.total ?? 0;
  const page = paymentsResult?.page ?? filters.page;
  const totalPages = paymentsResult?.totalPages ?? 1;

  return (
    <div className="space-y-5">
      {/* Filter Toolbar */}
      <Card variant="default" padding="sm" radius="2xl">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
          <div className="lg:col-span-4">
            <Select
              label="Policy"
              value={filters.policyId}
              onChange={(e) => onChangeFilters({ policyId: e.target.value, page: 1 })}
              options={[
                { value: '', label: 'All Policies' },
                ...policies.map((p) => ({
                  value: p.id,
                  label: `${p.policyName} (${p.policyNumber})`,
                })),
              ]}
            />
          </div>

          <div className="lg:col-span-3">
            <Select
              label="Payment Method"
              value={filters.paymentMethod}
              onChange={(e) =>
                onChangeFilters({
                  paymentMethod: e.target.value as '' | InsurancePaymentMethod,
                  page: 1,
                })
              }
              options={[
                { value: '', label: 'All Methods' },
                ...INSURANCE_PAYMENT_METHOD_OPTIONS,
              ]}
            />
          </div>

          <div className="lg:col-span-2">
            <Input
              type="date"
              label="From Date"
              value={filters.startDate}
              onChange={(e) => onChangeFilters({ startDate: e.target.value, page: 1 })}
            />
          </div>

          <div className="lg:col-span-2">
            <Input
              type="date"
              label="To Date"
              value={filters.endDate}
              error={dateRangeInvalid ? 'Must be on or after From Date' : undefined}
              onChange={(e) => onChangeFilters({ endDate: e.target.value, page: 1 })}
            />
          </div>

          <div className="lg:col-span-1 flex items-center justify-end gap-2">
            {hasActiveFilters && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onResetFilters}
                title="Clear payment filters"
                aria-label="Clear payment filters"
                leftIcon={<X className="w-3.5 h-3.5" />}
              >
                Reset
              </Button>
            )}
          </div>
        </div>
      </Card>

      {/* Error State */}
      {error && (
        <Card variant="error" padding="md" radius="2xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-sm text-rose-700 dark:text-rose-400">{error}</p>
            <Button variant="secondary" size="sm" onClick={onRetry} leftIcon={<RefreshCw className="w-4 h-4" />}>
              Retry
            </Button>
          </div>
        </Card>
      )}

      {/* Loading Skeleton */}
      {isLoading && !paymentsResult ? (
        <Card variant="skeleton" padding="md" radius="2xl" className="space-y-3">
          {[1, 2, 3, 4].map((idx) => (
            <div key={idx} className="h-12 rounded-xl bg-slate-200 dark:bg-white/[0.06]" />
          ))}
        </Card>
      ) : items.length === 0 ? (
        <EmptyState
          icon={Receipt}
          title={hasActiveFilters ? 'No matching payments found' : 'No premium payments recorded yet'}
          description={
            hasActiveFilters
              ? 'Try clearing or broadening your filter criteria to see recorded payments.'
              : 'Record premium payments against your insurance policies to build a complete payment ledger.'
          }
          action={
            hasActiveFilters ? (
              <Button variant="secondary" onClick={onResetFilters}>
                Clear Filters
              </Button>
            ) : policies.some((p) => p.isActive && p.status !== 'ARCHIVED') ? (
              <Button onClick={onRecordPaymentClick} leftIcon={<Plus className="w-4 h-4" />}>
                Record Payment
              </Button>
            ) : undefined
          }
        />
      ) : (
        <Card variant="default" padding="none" radius="2xl" className="overflow-hidden">
          {/* Header summary bar */}
          <div className="px-5 py-3.5 border-b border-slate-200/80 dark:border-white/[0.07] flex items-center justify-between gap-3 bg-slate-50/70 dark:bg-[#141724]/50">
            <p className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
              Showing <strong className="text-slate-900 dark:text-white">{items.length}</strong> of{' '}
              <strong className="text-slate-900 dark:text-white">{total}</strong>{' '}
              {total === 1 ? 'payment' : 'payments'}
            </p>
            {policies.some((p) => p.isActive && p.status !== 'ARCHIVED') && (
              <Button
                size="sm"
                variant="secondary"
                onClick={onRecordPaymentClick}
                leftIcon={<Plus className="w-3.5 h-3.5" />}
              >
                Record Payment
              </Button>
            )}
          </div>

          {/* Desktop Table */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full min-w-[740px] text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200/80 dark:border-white/[0.08] bg-[#F9FAFC] dark:bg-black/30 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-3.5 px-5">Policy</th>
                  <th className="py-3.5 px-4">Payment Date</th>
                  <th className="py-3.5 px-4 text-right">Amount</th>
                  <th className="py-3.5 px-4">Method</th>
                  <th className="py-3.5 px-4">Reference</th>
                  <th className="py-3.5 px-5">Billing Period</th>
                </tr>
              </thead>
              <tbody className="bg-white dark:bg-[#0F1118] divide-y divide-slate-100 dark:divide-white/[0.05] text-sm">
                {items.map((pay) => (
                  <tr
                    key={pay.id}
                    className="hover:bg-[#F9FAFC] dark:hover:bg-white/[0.03] transition-colors"
                  >
                    <td className="py-3.5 px-5 align-top">
                      <button
                        type="button"
                        onClick={() => onViewPolicy(pay.policyId)}
                        className="font-semibold text-slate-900 dark:text-white hover:text-violet-600 dark:hover:text-violet-400 transition-colors text-left cursor-pointer"
                      >
                        {pay.policyName || 'Policy'}
                      </button>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {pay.provider}
                        {pay.policyNumber ? ` · ${pay.policyNumber}` : ''}
                        {pay.termNumber ? ` · Term #${pay.termNumber}` : ''}
                      </p>
                      {pay.notes && (
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 line-clamp-1">
                          {pay.notes}
                        </p>
                      )}
                    </td>
                    <td className="py-3.5 px-4 align-top font-mono tabular-nums text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {formatCalendarDate(pay.paymentDate)}
                    </td>
                    <td className="py-3.5 px-4 align-top text-right font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                      {formatCurrency(pay.amountPaid, currency)}
                    </td>
                    <td className="py-3.5 px-4 align-top text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {INSURANCE_PAYMENT_METHOD_LABELS[pay.paymentMethod] || pay.paymentMethod}
                    </td>
                    <td className="py-3.5 px-4 align-top font-mono text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {pay.referenceNumber || '—'}
                    </td>
                    <td className="py-3.5 px-5 align-top font-mono tabular-nums text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {pay.billingPeriodStart || pay.billingPeriodEnd
                        ? `${formatCalendarDate(pay.billingPeriodStart)} – ${formatCalendarDate(pay.billingPeriodEnd)}`
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile Stacked List */}
          <div className="md:hidden divide-y divide-slate-200/70 dark:divide-white/[0.06]">
            {items.map((pay) => (
              <div key={pay.id} className="p-4 space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onViewPolicy(pay.policyId)}
                      className="text-sm font-semibold text-slate-900 dark:text-white hover:text-violet-600 dark:hover:text-violet-400 text-left cursor-pointer"
                    >
                      {pay.policyName || 'Policy'}
                    </button>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {pay.provider}
                      {pay.termNumber ? ` · Term #${pay.termNumber}` : ''}
                    </p>
                  </div>
                  <span className="font-mono tabular-nums font-semibold text-sm text-emerald-700 dark:text-emerald-400 shrink-0">
                    {formatCurrency(pay.amountPaid, currency)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-mono tabular-nums">{formatCalendarDate(pay.paymentDate)}</span>
                  <span aria-hidden="true">·</span>
                  <span>{INSURANCE_PAYMENT_METHOD_LABELS[pay.paymentMethod] || pay.paymentMethod}</span>
                  {pay.referenceNumber && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">Ref: {pay.referenceNumber}</span>
                    </>
                  )}
                </div>
                {(pay.billingPeriodStart || pay.billingPeriodEnd) && (
                  <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                    Period: {formatCalendarDate(pay.billingPeriodStart)} –{' '}
                    {formatCalendarDate(pay.billingPeriodEnd)}
                  </p>
                )}
                {pay.notes && (
                  <p className="text-xs text-slate-600 dark:text-slate-400">{pay.notes}</p>
                )}
              </div>
            ))}
          </div>

          {/* Pagination Footer */}
          {totalPages > 1 && (
            <div className="px-5 py-3.5 border-t border-slate-200/80 dark:border-white/[0.07] flex items-center justify-between gap-3">
              <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                Page {page} of {totalPages}
              </p>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={page <= 1 || isLoading}
                  onClick={() => onChangeFilters({ page: Math.max(1, page - 1) })}
                  leftIcon={<ChevronLeft className="w-3.5 h-3.5" />}
                >
                  Previous
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={page >= totalPages || isLoading}
                  onClick={() => onChangeFilters({ page: Math.min(totalPages, page + 1) })}
                  rightIcon={<ChevronRight className="w-3.5 h-3.5" />}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </Card>
      )}
    </div>
  );
};

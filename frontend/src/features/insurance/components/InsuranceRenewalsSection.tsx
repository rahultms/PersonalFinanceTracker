import React, { useState } from 'react';
import { InsurancePolicy, InsuranceRenewalsData } from '../../../types/index.ts';
import { formatCurrency } from '../../../utils/formatters.ts';
import { Card } from '../../../components/common/Card.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Badge } from '../../../components/common/Badge.tsx';
import { EmptyState } from '../../../components/common/EmptyState.tsx';
import {
  INSURANCE_FREQUENCY_LABELS,
  INSURANCE_POLICY_TYPE_LABELS,
  formatCalendarDate,
  getEffectiveStatusBadge,
  getRenewalStatusLabel,
  getStoredStatusLabel,
} from './InsuranceDashboardSection.tsx';
import { CalendarClock, RefreshCw, Eye, RotateCw, Info } from 'lucide-react';

interface InsuranceRenewalsSectionProps {
  renewals: InsuranceRenewalsData | null;
  isLoading: boolean;
  error: string | null;
  currency: string;
  windowDays: number;
  onChangeWindowDays: (days: number) => void;
  onRetry: () => void;
  onViewPolicy: (policyId: string) => void;
  onRenewPolicy: (policy: InsurancePolicy) => void;
}

type RenewalBucket = 'ALL' | 'OVERDUE' | 'UPCOMING' | 'EXPIRED' | 'LAPSED';

export const InsuranceRenewalsSection: React.FC<InsuranceRenewalsSectionProps> = ({
  renewals,
  isLoading,
  error,
  currency,
  windowDays,
  onChangeWindowDays,
  onRetry,
  onViewPolicy,
  onRenewPolicy,
}) => {
  const [bucket, setBucket] = useState<RenewalBucket>('ALL');

  if (isLoading && !renewals) {
    return (
      <div className="space-y-4" aria-busy="true" aria-label="Loading renewals">
        {[1, 2, 3].map((idx) => (
          <Card key={idx} variant="skeleton" padding="md" radius="2xl" className="h-24">
            <div className="h-4 w-40 sm:w-48 max-w-full rounded bg-slate-200 dark:bg-white/[0.08] mb-2" />
            <div className="h-3 w-full max-w-[288px] rounded bg-slate-200 dark:bg-white/[0.06]" />
          </Card>
        ))}
      </div>
    );
  }

  if (error && !renewals) {
    return (
      <Card variant="error" padding="lg" radius="2xl">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-rose-700 dark:text-rose-400">
              Unable to load renewals
            </h3>
            <p className="text-sm text-rose-600 dark:text-rose-300 mt-0.5">{error}</p>
          </div>
          <Button variant="secondary" size="sm" onClick={onRetry} leftIcon={<RefreshCw className="w-4 h-4" />}>
            Retry
          </Button>
        </div>
      </Card>
    );
  }

  if (!renewals) return null;

  const sections: Array<{
    key: Exclude<RenewalBucket, 'ALL'>;
    title: string;
    description: string;
    items: InsurancePolicy[];
    badgeVariant: 'danger' | 'warning' | 'amber';
  }> = [
    {
      key: 'OVERDUE',
      title: 'Renewal Overdue (In-Force Term)',
      description: 'Renewal action date has passed while the current policy term has not yet expired.',
      items: renewals.overdueRenewals,
      badgeVariant: 'danger',
    },
    {
      key: 'UPCOMING',
      title: `Upcoming Policy Renewals (${renewals.windowDays} Days)`,
      description: 'Active policies whose policy renewal deadline falls within the selected window.',
      items: renewals.upcomingRenewals,
      badgeVariant: 'warning',
    },
    {
      key: 'EXPIRED',
      title: 'Expired Policies',
      description: 'Stored as active, but the current policy term end date has passed. Renew to start a new term.',
      items: renewals.expiredPolicies,
      badgeVariant: 'danger',
    },
    {
      key: 'LAPSED',
      title: 'Lapsed Policies',
      description: 'Policies marked as lapsed. Explicit reinstatement confirmation is required to renew.',
      items: renewals.lapsedPolicies,
      badgeVariant: 'amber',
    },
  ];

  const totalCount =
    renewals.overdueRenewals.length +
    renewals.upcomingRenewals.length +
    renewals.expiredPolicies.length +
    renewals.lapsedPolicies.length;

  const visibleSections =
    bucket === 'ALL'
      ? sections.filter((s) => s.items.length > 0)
      : sections.filter((s) => s.key === bucket);

  return (
    <div className="space-y-5">
      {/* Scope clarity note + Controls */}
      <Card variant="subtle" padding="sm" radius="2xl">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-400">
            <Info className="w-4 h-4 text-violet-600 dark:text-violet-400 shrink-0 mt-0.5" aria-hidden="true" />
            <p className="leading-relaxed">
              This view tracks <strong className="text-slate-900 dark:text-slate-200">policy term renewal deadlines</strong> and
              term expiries as of <span className="font-mono tabular-nums">{formatCalendarDate(renewals.asOfDate)}</span>.
              Recording a premium payment does not change a policy&apos;s renewal date.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
              Window:
            </span>
            <div
              className="inline-flex items-center gap-1 p-1 rounded-xl bg-white dark:bg-[#0F1118] border border-slate-200 dark:border-white/[0.08]"
              role="group"
              aria-label="Renewal lookahead window"
            >
              {[15, 30, 60, 90].map((days) => (
                <button
                  key={days}
                  type="button"
                  onClick={() => onChangeWindowDays(days)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    windowDays === days
                      ? 'bg-violet-600 text-white'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {days}d
                </button>
              ))}
            </div>
          </div>
        </div>
      </Card>

      {/* Bucket Filter Bar */}
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            { id: 'ALL', label: `All (${totalCount})` },
            { id: 'OVERDUE', label: `Overdue (${renewals.overdueRenewals.length})` },
            { id: 'UPCOMING', label: `Upcoming (${renewals.upcomingRenewals.length})` },
            { id: 'EXPIRED', label: `Expired (${renewals.expiredPolicies.length})` },
            { id: 'LAPSED', label: `Lapsed (${renewals.lapsedPolicies.length})` },
          ] as Array<{ id: RenewalBucket; label: string }>
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setBucket(tab.id)}
            className={`px-3.5 py-2 text-xs font-medium rounded-xl border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              bucket === tab.id
                ? 'bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-600/15 dark:text-violet-200 dark:border-violet-500/30'
                : 'bg-white dark:bg-[#0F1118] text-slate-600 dark:text-slate-400 border-slate-200 dark:border-white/[0.08] hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Sections */}
      {totalCount === 0 ? (
        <EmptyState
          icon={CalendarClock}
          title="All policy renewals are on track"
          description={`No active policies have renewals due within ${renewals.windowDays} days, and you have no expired or lapsed policies requiring action.`}
        />
      ) : visibleSections.every((s) => s.items.length === 0) ? (
        <EmptyState
          icon={CalendarClock}
          title="No policies in this category"
          description="Select another renewal category above or expand the lookahead window."
        />
      ) : (
        <div className="space-y-5">
          {visibleSections.map((section) => {
            if (section.items.length === 0) return null;
            return (
              <Card key={section.key} variant="default" padding="none" radius="2xl" className="overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200/80 dark:border-white/[0.07] flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 dark:bg-[#141724]/50">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                      {section.title}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {section.description}
                    </p>
                  </div>
                  <Badge variant={section.badgeVariant} size="sm">
                    {section.items.length} {section.items.length === 1 ? 'policy' : 'policies'}
                  </Badge>
                </div>

                <div className="divide-y divide-slate-200/80 dark:divide-white/[0.06]">
                  {section.items.map((policy) => {
                    const effectiveMeta = getEffectiveStatusBadge(policy.effectiveStatus);
                    const isLapsed = policy.status === 'LAPSED';
                    return (
                      <div
                        key={policy.id}
                        className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-slate-50/70 dark:hover:bg-white/[0.02] transition-colors"
                      >
                        <div className="space-y-1.5 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <button
                              type="button"
                              onClick={() => onViewPolicy(policy.id)}
                              className="text-sm font-semibold text-slate-900 dark:text-white hover:text-violet-600 dark:hover:text-violet-400 transition-colors text-left cursor-pointer"
                            >
                              {policy.policyName}
                            </button>
                            <Badge variant={effectiveMeta.variant} size="sm">
                              {effectiveMeta.label}
                            </Badge>
                            {policy.status !== policy.effectiveStatus && (
                              <span className="text-xs text-slate-500 dark:text-slate-400">
                                Stored: {getStoredStatusLabel(policy.status)}
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                            <span>{policy.provider}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono">{policy.policyNumber}</span>
                            <span aria-hidden="true">·</span>
                            <span>{INSURANCE_POLICY_TYPE_LABELS[policy.policyType]}</span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {getRenewalStatusLabel(policy.renewalStatus, policy.daysUntilRenewal)}
                            </span>
                          </div>
                        </div>

                        <div className="flex flex-wrap sm:flex-nowrap items-center justify-between lg:justify-end gap-4 shrink-0">
                          <div className="grid grid-cols-3 gap-4 text-left sm:text-right">
                            <div>
                              <p className="text-[11px] text-slate-500 dark:text-slate-400">Renewal Date</p>
                              <p className="text-xs font-mono tabular-nums font-semibold text-slate-900 dark:text-white mt-0.5">
                                {formatCalendarDate(policy.renewalDate)}
                              </p>
                            </div>
                            <div>
                              <p className="text-[11px] text-slate-500 dark:text-slate-400">Term Ends</p>
                              <p className="text-xs font-mono tabular-nums font-medium text-slate-700 dark:text-slate-300 mt-0.5">
                                {formatCalendarDate(policy.endDate)}
                              </p>
                            </div>
                            <div>
                              <p className="text-[11px] text-slate-500 dark:text-slate-400">Premium</p>
                              <p className="text-xs font-mono tabular-nums font-semibold text-slate-900 dark:text-white mt-0.5">
                                {formatCurrency(policy.premiumAmount, currency)}
                                <span className="text-slate-500 dark:text-slate-400 font-normal">
                                  /{INSURANCE_FREQUENCY_LABELS[policy.premiumFrequency]}
                                </span>
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => onViewPolicy(policy.id)}
                              leftIcon={<Eye className="w-3.5 h-3.5" />}
                            >
                              Details
                            </Button>
                            <Button
                              size="sm"
                              variant="primary"
                              onClick={() => onRenewPolicy(policy)}
                              leftIcon={<RotateCw className="w-3.5 h-3.5" />}
                            >
                              {isLapsed ? 'Reinstate & Renew' : 'Renew'}
                            </Button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
};

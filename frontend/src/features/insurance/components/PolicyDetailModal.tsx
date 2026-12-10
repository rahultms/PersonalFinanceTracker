import React, { useEffect, useState } from 'react';
import {
  InsurancePolicy,
  InsurancePolicyDetail,
  InsurancePolicyTerm,
  InsuranceTermSnapshot,
} from '../../../types/index.ts';
import { api } from '../../../services/api.ts';
import { formatCurrency, formatDateTime } from '../../../utils/formatters.ts';
import { Modal } from '../../../components/common/Modal.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Badge } from '../../../components/common/Badge.tsx';
import { Card } from '../../../components/common/Card.tsx';
import {
  INSURANCE_FREQUENCY_LABELS,
  INSURANCE_PAYMENT_METHOD_LABELS,
  INSURANCE_POLICY_TYPE_LABELS,
  canPermanentlyDeletePolicy,
  formatCalendarDate,
  formatInsuranceApiError,
  getEffectiveStatusBadge,
  getRenewalStatusLabel,
  getStoredStatusLabel,
} from './InsuranceDashboardSection.tsx';
import {
  Edit2,
  FileEdit,
  RotateCw,
  CreditCard,
  Archive,
  RotateCcw,
  Trash2,
  Lock,
  History,
  Receipt,
  ClipboardList,
  RefreshCw,
} from 'lucide-react';

interface PolicyDetailModalProps {
  isOpen: boolean;
  policyId: string | null;
  initialDetail?: InsurancePolicyDetail | null;
  refreshToken?: number;
  currency: string;
  onClose: () => void;
  onEdit: (policy: InsurancePolicy) => void;
  onAmendTerm: (policy: InsurancePolicy) => void;
  onRenew: (policy: InsurancePolicy) => void;
  onRecordPayment: (policy: InsurancePolicy, terms: InsurancePolicyTerm[]) => void;
  onArchive: (policy: InsurancePolicy) => void;
  onRestore: (policy: InsurancePolicy) => void;
  onDelete: (policy: InsurancePolicy) => void;
}

type DetailTab = 'overview' | 'terms' | 'payments' | 'amendments';

const SNAPSHOT_FIELD_LABELS: Array<{ key: keyof InsuranceTermSnapshot; label: string; isMoney?: boolean; isDate?: boolean }> = [
  { key: 'sumInsured', label: 'Sum Insured', isMoney: true },
  { key: 'premiumAmount', label: 'Premium', isMoney: true },
  { key: 'premiumFrequency', label: 'Frequency' },
  { key: 'startDate', label: 'Start Date', isDate: true },
  { key: 'endDate', label: 'End Date', isDate: true },
  { key: 'renewalDate', label: 'Renewal Date', isDate: true },
];

export const PolicyDetailModal: React.FC<PolicyDetailModalProps> = ({
  isOpen,
  policyId,
  initialDetail = null,
  refreshToken = 0,
  currency,
  onClose,
  onEdit,
  onAmendTerm,
  onRenew,
  onRecordPayment,
  onArchive,
  onRestore,
  onDelete,
}) => {
  const [detail, setDetail] = useState<InsurancePolicyDetail | null>(initialDetail);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<DetailTab>('overview');

  const loadDetail = async (id: string, signal?: AbortSignal) => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.insurance.getPolicyDetail(id, 30, { signal });
      setDetail(res);
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      setError(formatInsuranceApiError(err, 'Failed to load policy details.'));
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (!isOpen || !policyId) {
      setDetail(null);
      setError(null);
      setActiveTab('overview');
      return;
    }
    const controller = new AbortController();
    loadDetail(policyId, controller.signal);
    return () => controller.abort();
  }, [isOpen, policyId, refreshToken]);

  const currentTerm =
    detail?.terms.find((t) => t.id === detail.currentTermId) ||
    detail?.terms.find((t) => t.termStatus === 'ACTIVE') ||
    null;

  const isArchived = detail ? !detail.isActive || detail.status === 'ARCHIVED' : false;
  const isCancelled = detail?.status === 'CANCELLED';
  const canEdit = Boolean(detail && !isArchived);
  const canRenew = Boolean(detail && !isArchived && !isCancelled);
  const canAmend = Boolean(detail && !isArchived && currentTerm);
  const canPay = Boolean(detail && !isArchived);
  const canHardDelete = Boolean(detail && canPermanentlyDeletePolicy(detail));

  const formatSnapshotVal = (
    key: keyof InsuranceTermSnapshot,
    val: string,
    isMoney?: boolean,
    isDate?: boolean
  ): string => {
    if (isMoney) return formatCurrency(val, currency);
    if (isDate) return formatCalendarDate(val);
    if (key === 'premiumFrequency') {
      return INSURANCE_FREQUENCY_LABELS[val as keyof typeof INSURANCE_FREQUENCY_LABELS] || val;
    }
    return val;
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={detail ? detail.policyName : 'Policy Details'}
      description={
        detail
          ? `${detail.provider} · ${detail.policyNumber} · ${INSURANCE_POLICY_TYPE_LABELS[detail.policyType]}`
          : 'Loading policy history and coverage details'
      }
      maxWidth="xl"
    >
      {isLoading && !detail ? (
        <div className="space-y-4 py-4" aria-busy="true">
          <div className="h-20 rounded-2xl bg-slate-100 dark:bg-[#141724] animate-pulse" />
          <div className="h-32 rounded-2xl bg-slate-100 dark:bg-[#141724] animate-pulse" />
        </div>
      ) : error ? (
        <Card variant="error" padding="md" radius="2xl">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-sm text-rose-700 dark:text-rose-300">{error}</p>
            {policyId && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => loadDetail(policyId)}
                leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
              >
                Retry
              </Button>
            )}
          </div>
        </Card>
      ) : detail ? (
        <div className="space-y-5 text-left">
          {/* Status & Action Strip */}
          <div className="flex flex-col gap-3 pb-4 border-b border-slate-200/80 dark:border-white/[0.07]">
            <div className="flex flex-wrap items-center gap-2">
              {(() => {
                const eff = getEffectiveStatusBadge(detail.effectiveStatus);
                return (
                  <Badge variant={eff.variant} size="md">
                    Effective: {eff.label}
                  </Badge>
                );
              })()}
              <Badge variant="slate" size="md">
                Stored: {getStoredStatusLabel(detail.status)}
              </Badge>
              <span className="text-xs text-slate-600 dark:text-slate-400">
                {getRenewalStatusLabel(detail.renewalStatus, detail.daysUntilRenewal)}
              </span>
              {detail.isCurrentTermLocked && (
                <Badge variant="amber" size="sm" title="Payments exist on the current term; use Amend Term for financial or date edits">
                  <Lock className="w-3 h-3" />
                  Term Locked
                </Badge>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {canEdit && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => onEdit(detail)}
                  leftIcon={<Edit2 className="w-3.5 h-3.5" />}
                >
                  {detail.isCurrentTermLocked ? 'Edit Metadata' : 'Edit Policy'}
                </Button>
              )}
              {canAmend && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => onAmendTerm(detail)}
                  leftIcon={<FileEdit className="w-3.5 h-3.5" />}
                >
                  Amend Term
                </Button>
              )}
              {canRenew && (
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => onRenew(detail)}
                  leftIcon={<RotateCw className="w-3.5 h-3.5" />}
                >
                  {detail.status === 'LAPSED' ? 'Reinstate & Renew' : 'Renew Policy'}
                </Button>
              )}
              {canPay && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => onRecordPayment(detail, detail.terms)}
                  leftIcon={<CreditCard className="w-3.5 h-3.5" />}
                >
                  Record Payment
                </Button>
              )}
              {isArchived ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => onRestore(detail)}
                  leftIcon={<RotateCcw className="w-3.5 h-3.5" />}
                >
                  Restore
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => onArchive(detail)}
                  leftIcon={<Archive className="w-3.5 h-3.5" />}
                >
                  Archive
                </Button>
              )}
              {canHardDelete && (
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => onDelete(detail)}
                  leftIcon={<Trash2 className="w-3.5 h-3.5" />}
                >
                  Delete
                </Button>
              )}
            </div>
          </div>

          {/* Section Sub-Navigation Tabs */}
          <div
            className="flex flex-wrap items-center gap-1.5 border-b border-slate-200/80 dark:border-white/[0.07] pb-2"
            role="tablist"
            aria-label="Policy detail sections"
          >
            {(
              [
                { id: 'overview', label: 'Overview', icon: ClipboardList },
                { id: 'terms', label: `Terms (${detail.terms.length})`, icon: History },
                { id: 'payments', label: `Payments (${detail.payments.length})`, icon: Receipt },
                { id: 'amendments', label: `Amendments (${detail.amendments.length})`, icon: FileEdit },
              ] as Array<{ id: DetailTab; label: string; icon: React.ElementType }>
            ).map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-violet-50 text-violet-700 border border-violet-200 dark:bg-violet-600/15 dark:text-violet-200 dark:border-violet-500/30'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white border border-transparent'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* TAB 1: Overview */}
          {activeTab === 'overview' && (
            <div className="space-y-5">
              {/* Current Term Highlight */}
              <Card variant="subtle" padding="md" radius="2xl">
                <div className="flex items-center justify-between gap-2 mb-3">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                    Current Term {currentTerm ? `#${currentTerm.termNumber}` : ''}
                  </h4>
                  <Badge variant="violet" size="sm">Current</Badge>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                  <div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">Sum Insured</p>
                    <p className="text-base font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-0.5">
                      {formatCurrency(detail.sumInsured, currency)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">Premium</p>
                    <p className="text-base font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-0.5">
                      {formatCurrency(detail.premiumAmount, currency)}{' '}
                      <span className="text-xs font-sans font-normal text-slate-500 dark:text-slate-400">
                        / {INSURANCE_FREQUENCY_LABELS[detail.premiumFrequency]}
                      </span>
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">Annualized Premium</p>
                    <p className="text-base font-bold font-mono tabular-nums text-violet-700 dark:text-violet-400 mt-0.5">
                      {formatCurrency(detail.annualizedPremium, currency)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">Term Start</p>
                    <p className="text-sm font-mono tabular-nums font-medium text-slate-800 dark:text-slate-200 mt-0.5">
                      {formatCalendarDate(detail.startDate)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">Term End</p>
                    <p className="text-sm font-mono tabular-nums font-medium text-slate-800 dark:text-slate-200 mt-0.5">
                      {formatCalendarDate(detail.endDate)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">Policy Renewal Date</p>
                    <p className="text-sm font-mono tabular-nums font-semibold text-slate-900 dark:text-white mt-0.5">
                      {formatCalendarDate(detail.renewalDate)}
                    </p>
                  </div>
                </div>
              </Card>

              {/* Metadata & Nominee Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Policy &amp; Coverage Metadata
                  </h4>
                  <dl className="space-y-1.5 text-xs">
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Insured Members</dt>
                      <dd className="text-slate-900 dark:text-white font-medium text-right">
                        {detail.insuredMembers || '—'}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Total Paid (All Terms)</dt>
                      <dd className="text-emerald-700 dark:text-emerald-400 font-mono tabular-nums font-semibold text-right">
                        {formatCurrency(detail.totalPaidAmount, currency)}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Recorded Payments</dt>
                      <dd className="text-slate-900 dark:text-white font-mono tabular-nums text-right">
                        {detail.paymentCount} ({detail.currentTermPaymentCount} in current term)
                      </dd>
                    </div>
                    {detail.archivedAt && (
                      <div className="flex justify-between gap-2">
                        <dt className="text-slate-500 dark:text-slate-400">Archived On</dt>
                        <dd className="text-slate-700 dark:text-slate-300 text-right">
                          {formatDateTime(detail.archivedAt)}
                          {detail.archivedFromStatus
                            ? ` (was ${getStoredStatusLabel(detail.archivedFromStatus)})`
                            : ''}
                        </dd>
                      </div>
                    )}
                  </dl>
                </div>

                <div className="space-y-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Nominee Details
                  </h4>
                  <dl className="space-y-1.5 text-xs">
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Nominee Name</dt>
                      <dd className="text-slate-900 dark:text-white font-medium text-right">
                        {detail.nomineeName || '—'}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Relation</dt>
                      <dd className="text-slate-900 dark:text-white text-right">
                        {detail.nomineeRelation || '—'}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Contact</dt>
                      <dd className="text-slate-900 dark:text-white font-mono text-right">
                        {detail.nomineeContact || '—'}
                      </dd>
                    </div>
                  </dl>
                </div>
              </div>

              {detail.notes && (
                <div className="pt-3 border-t border-slate-200/80 dark:border-white/[0.07]">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                    Notes
                  </h4>
                  <p className="text-xs text-slate-700 dark:text-slate-300 whitespace-pre-wrap leading-relaxed">
                    {detail.notes}
                  </p>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: Complete Historical Term Timeline */}
          {activeTab === 'terms' && (
            <div className="space-y-3">
              {[...detail.terms]
                .sort((a, b) => b.termNumber - a.termNumber)
                .map((term) => {
                  const isCurrent = term.id === detail.currentTermId;
                  return (
                    <Card
                      key={term.id}
                      variant={isCurrent ? 'default' : 'subtle'}
                      padding="sm"
                      radius="2xl"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-semibold text-slate-900 dark:text-white">
                            Term #{term.termNumber}
                          </span>
                          {isCurrent ? (
                            <Badge variant="violet" size="sm">Current Term</Badge>
                          ) : (
                            <Badge variant="slate" size="sm">
                              Historical · {term.termStatus}
                            </Badge>
                          )}
                          {term.gapDaysFromPreviousTerm !== null && term.gapDaysFromPreviousTerm > 0 && (
                            <Badge variant="warning" size="sm">
                              {term.gapDaysFromPreviousTerm}d gap after prior term
                            </Badge>
                          )}
                        </div>
                        <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {formatCalendarDate(term.startDate)} – {formatCalendarDate(term.endDate)}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                        <div>
                          <span className="text-slate-500 dark:text-slate-400 block">Sum Insured</span>
                          <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                            {formatCurrency(term.sumInsured, currency)}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500 dark:text-slate-400 block">Premium</span>
                          <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                            {formatCurrency(term.premiumAmount, currency)}/
                            {INSURANCE_FREQUENCY_LABELS[term.premiumFrequency]}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500 dark:text-slate-400 block">Renewal Date</span>
                          <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                            {formatCalendarDate(term.renewalDate)}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500 dark:text-slate-400 block">Payments</span>
                          <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400 font-medium">
                            {term.paymentCount} ({formatCurrency(term.totalPaidAmount, currency)})
                          </span>
                        </div>
                      </div>

                      {term.notes && (
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-2 pt-2 border-t border-slate-200/70 dark:border-white/[0.06]">
                          {term.notes}
                        </p>
                      )}
                    </Card>
                  );
                })}
            </div>
          )}

          {/* TAB 3: Premium Payment History */}
          {activeTab === 'payments' && (
            <div className="space-y-3">
              {detail.payments.length === 0 ? (
                <div className="py-8 text-center">
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    No premium payments have been recorded for this policy yet.
                  </p>
                  {canPay && (
                    <div className="mt-3">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => onRecordPayment(detail, detail.terms)}
                        leftIcon={<CreditCard className="w-3.5 h-3.5" />}
                      >
                        Record First Payment
                      </Button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="divide-y divide-slate-200/80 dark:divide-white/[0.06] border border-slate-200/80 dark:border-white/[0.08] rounded-2xl overflow-hidden">
                  {detail.payments.map((pay) => (
                    <div
                      key={pay.id}
                      className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-white dark:bg-[#0F1118]"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap text-xs">
                          <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                            {formatCalendarDate(pay.paymentDate)}
                          </span>
                          <span aria-hidden="true" className="text-slate-400">·</span>
                          <span className="text-slate-600 dark:text-slate-300">
                            {INSURANCE_PAYMENT_METHOD_LABELS[pay.paymentMethod]}
                          </span>
                          {pay.termNumber && (
                            <>
                              <span aria-hidden="true" className="text-slate-400">·</span>
                              <span className="text-slate-500 dark:text-slate-400">
                                Term #{pay.termNumber}
                              </span>
                            </>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                          {pay.referenceNumber ? `Ref: ${pay.referenceNumber}` : 'No reference'}
                          {(pay.billingPeriodStart || pay.billingPeriodEnd) &&
                            ` · Period ${formatCalendarDate(pay.billingPeriodStart)} – ${formatCalendarDate(pay.billingPeriodEnd)}`}
                        </p>
                        {pay.notes && (
                          <p className="text-xs text-slate-500 dark:text-slate-400">{pay.notes}</p>
                        )}
                      </div>
                      <span className="font-mono tabular-nums font-semibold text-sm text-emerald-700 dark:text-emerald-400 shrink-0">
                        {formatCurrency(pay.amountPaid, currency)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 4: Amendment Audit History */}
          {activeTab === 'amendments' && (
            <div className="space-y-3">
              {detail.amendments.length === 0 ? (
                <div className="py-8 text-center">
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    No term amendments have been recorded for this policy.
                  </p>
                </div>
              ) : (
                detail.amendments.map((amend) => {
                  const diffs = SNAPSHOT_FIELD_LABELS.filter(
                    (f) => amend.previousValues[f.key] !== amend.newValues[f.key]
                  );
                  return (
                    <Card key={amend.id} variant="subtle" padding="sm" radius="2xl">
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                        <span className="text-xs font-semibold text-slate-900 dark:text-white">
                          {amend.termNumber ? `Term #${amend.termNumber} Amendment` : 'Term Amendment'}
                        </span>
                        <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {formatDateTime(amend.amendedAt)}
                        </span>
                      </div>
                      <p className="text-xs text-slate-700 dark:text-slate-300 mb-3">
                        <span className="text-slate-500 dark:text-slate-400">Reason: </span>
                        {amend.reason}
                      </p>
                      {diffs.length > 0 && (
                        <div className="space-y-1.5 pt-2 border-t border-slate-200/70 dark:border-white/[0.06]">
                          {diffs.map((f) => (
                            <div
                              key={f.key}
                              className="flex flex-wrap items-center justify-between gap-2 text-xs"
                            >
                              <span className="text-slate-500 dark:text-slate-400">{f.label}</span>
                              <span className="font-mono tabular-nums">
                                <span className="text-slate-500 dark:text-slate-400 line-through mr-2">
                                  {formatSnapshotVal(f.key, amend.previousValues[f.key], f.isMoney, f.isDate)}
                                </span>
                                <span className="text-slate-900 dark:text-white font-semibold">
                                  {formatSnapshotVal(f.key, amend.newValues[f.key], f.isMoney, f.isDate)}
                                </span>
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </Card>
                  );
                })
              )}
            </div>
          )}
        </div>
      ) : null}
    </Modal>
  );
};

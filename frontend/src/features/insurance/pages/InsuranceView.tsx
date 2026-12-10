import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  InsuranceDashboardData,
  InsuranceEffectiveStatus,
  InsurancePaginatedResult,
  InsurancePolicy,
  InsurancePolicyListParams,
  InsurancePolicyTerm,
  InsurancePolicyType,
  InsurancePremiumPayment,
  InsuranceRenewalsData,
} from '../../../types/index.ts';
import { api } from '../../../services/api.ts';
import { useAuth } from '../../../context/AuthContext.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { formatCurrency } from '../../../utils/formatters.ts';
import { Card } from '../../../components/common/Card.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Badge } from '../../../components/common/Badge.tsx';
import { Input } from '../../../components/common/Input.tsx';
import { Select } from '../../../components/common/Select.tsx';
import { EmptyState } from '../../../components/common/EmptyState.tsx';
import { ConfirmationModal } from '../../../components/common/ConfirmationModal.tsx';
import {
  InsuranceDashboardSection,
  INSURANCE_FREQUENCY_LABELS,
  INSURANCE_POLICY_TYPE_LABELS,
  INSURANCE_POLICY_TYPE_OPTIONS,
  canPermanentlyDeletePolicy,
  formatCalendarDate,
  formatInsuranceApiError,
  getEffectiveStatusBadge,
  getStoredStatusLabel,
} from '../components/InsuranceDashboardSection.tsx';
import { InsuranceRenewalsSection } from '../components/InsuranceRenewalsSection.tsx';
import {
  InsurancePaymentsSection,
  PaymentsFilterState,
} from '../components/InsurancePaymentsSection.tsx';
import { PolicyFormModal } from '../components/PolicyFormModal.tsx';
import { PolicyDetailModal } from '../components/PolicyDetailModal.tsx';
import { AmendTermModal } from '../components/AmendTermModal.tsx';
import { RenewPolicyModal } from '../components/RenewPolicyModal.tsx';
import { RecordPaymentModal } from '../components/RecordPaymentModal.tsx';
import {
  ShieldCheck,
  Plus,
  CreditCard,
  Search,
  Eye,
  Edit2,
  FileEdit,
  RotateCw,
  Archive,
  RotateCcw,
  Trash2,
  Lock,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  X,
  CalendarClock,
  Receipt,
  LayoutGrid,
} from 'lucide-react';

type InsuranceWorkspaceTab = 'overview' | 'renewals' | 'payments';

const EFFECTIVE_STATUS_FILTER_OPTIONS: Array<{
  value: '' | InsuranceEffectiveStatus;
  label: string;
}> = [
  { value: '', label: 'All Statuses' },
  { value: 'ACTIVE', label: 'Active' },
  { value: 'EXPIRED', label: 'Expired' },
  { value: 'LAPSED', label: 'Lapsed' },
  { value: 'CANCELLED', label: 'Cancelled' },
  { value: 'ARCHIVED', label: 'Archived' },
];

type InsurancePolicySortBy = NonNullable<InsurancePolicyListParams['sortBy']>;
type InsuranceSortOrder = NonNullable<InsurancePolicyListParams['sortOrder']>;

const SORT_BY_OPTIONS: Array<{ value: InsurancePolicySortBy; label: string }> = [
  { value: 'renewalDate', label: 'Renewal Date' },
  { value: 'endDate', label: 'Expiry Date' },
  { value: 'premiumAmount', label: 'Premium Amount' },
  { value: 'sumInsured', label: 'Sum Insured' },
  { value: 'policyName', label: 'Policy Name' },
  { value: 'createdAt', label: 'Date Added' },
];

const INITIAL_PAYMENTS_FILTERS: PaymentsFilterState = {
  policyId: '',
  paymentMethod: '',
  startDate: '',
  endDate: '',
  page: 1,
};

export const InsuranceView: React.FC = () => {
  const { user } = useAuth();
  const { success: toastSuccess, error: toastError } = useToast();
  const currency = user?.currency || 'INR';

  // Workspace tab & shared window
  const [activeTab, setActiveTab] = useState<InsuranceWorkspaceTab>('overview');
  const [renewalWindowDays, setRenewalWindowDays] = useState<number>(30);

  // Dashboard state
  const [dashboard, setDashboard] = useState<InsuranceDashboardData | null>(null);
  const [isDashboardLoading, setIsDashboardLoading] = useState<boolean>(true);
  const [dashboardError, setDashboardError] = useState<string | null>(null);

  // Policy list filters & pagination
  const [searchInput, setSearchInput] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [policyTypeFilter, setPolicyTypeFilter] = useState<'' | InsurancePolicyType>('');
  const [statusFilter, setStatusFilter] = useState<'' | InsuranceEffectiveStatus>('');
  const [includeArchived, setIncludeArchived] = useState<boolean>(false);
  const [sortBy, setSortBy] = useState<InsurancePolicySortBy>('renewalDate');
  const [sortOrder, setSortOrder] = useState<InsuranceSortOrder>('asc');
  const [policiesPage, setPoliciesPage] = useState<number>(1);
  const policiesLimit = 10;

  const [policiesResult, setPoliciesResult] =
    useState<InsurancePaginatedResult<InsurancePolicy> | null>(null);
  const [isPoliciesLoading, setIsPoliciesLoading] = useState<boolean>(true);
  const [policiesError, setPoliciesError] = useState<string | null>(null);

  // Unfiltered policy list for dropdowns (Record Payment modal & Payments filter)
  const [allPolicies, setAllPolicies] = useState<InsurancePolicy[]>([]);

  // Renewals state
  const [renewals, setRenewals] = useState<InsuranceRenewalsData | null>(null);
  const [isRenewalsLoading, setIsRenewalsLoading] = useState<boolean>(false);
  const [renewalsError, setRenewalsError] = useState<string | null>(null);

  // Payments state
  const [paymentsFilters, setPaymentsFilters] = useState<PaymentsFilterState>(
    INITIAL_PAYMENTS_FILTERS
  );
  const [paymentsResult, setPaymentsResult] =
    useState<InsurancePaginatedResult<InsurancePremiumPayment> | null>(null);
  const [isPaymentsLoading, setIsPaymentsLoading] = useState<boolean>(false);
  const [paymentsError, setPaymentsError] = useState<string | null>(null);

  // Modals state
  const [isPolicyFormOpen, setIsPolicyFormOpen] = useState<boolean>(false);
  const [editingPolicy, setEditingPolicy] = useState<InsurancePolicy | null>(null);

  const [detailPolicyId, setDetailPolicyId] = useState<string | null>(null);
  const [detailRefreshToken, setDetailRefreshToken] = useState<number>(0);

  const [amendingPolicy, setAmendingPolicy] = useState<InsurancePolicy | null>(null);
  const [renewingPolicy, setRenewingPolicy] = useState<InsurancePolicy | null>(null);

  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState<boolean>(false);
  const [paymentTargetPolicy, setPaymentTargetPolicy] = useState<InsurancePolicy | null>(null);
  const [paymentTargetTerms, setPaymentTargetTerms] = useState<InsurancePolicyTerm[] | undefined>(
    undefined
  );

  // Archive / Delete confirmation state
  const [archiveTarget, setArchiveTarget] = useState<InsurancePolicy | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<InsurancePolicy | null>(null);
  const [isConfirmActionLoading, setIsConfirmActionLoading] = useState<boolean>(false);
  const [restoringPolicyId, setRestoringPolicyId] = useState<string | null>(null);

  const policiesSectionRef = useRef<HTMLDivElement | null>(null);

  // Debounce policy search input
  useEffect(() => {
    const handle = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPoliciesPage(1);
    }, 300);
    return () => clearTimeout(handle);
  }, [searchInput]);

  // Load dashboard
  const loadDashboard = useCallback(async () => {
    setIsDashboardLoading(true);
    setDashboardError(null);
    try {
      const data = await api.insurance.getDashboard(renewalWindowDays);
      setDashboard(data);
    } catch (err: unknown) {
      setDashboardError(formatInsuranceApiError(err, 'Failed to load insurance summary.'));
    } finally {
      setIsDashboardLoading(false);
    }
  }, [renewalWindowDays]);

  // Load filtered policies
  const loadPolicies = useCallback(async () => {
    setIsPoliciesLoading(true);
    setPoliciesError(null);
    try {
      const effectiveIncludeArchived = includeArchived || statusFilter === 'ARCHIVED';
      const data = await api.insurance.listPolicies({
        search: debouncedSearch || undefined,
        policyType: policyTypeFilter || undefined,
        status: statusFilter || undefined,
        includeArchived: effectiveIncludeArchived,
        sortBy,
        sortOrder,
        page: policiesPage,
        limit: policiesLimit,
      });
      setPoliciesResult(data);
    } catch (err: unknown) {
      setPoliciesError(formatInsuranceApiError(err, 'Failed to load insurance policies.'));
    } finally {
      setIsPoliciesLoading(false);
    }
  }, [
    debouncedSearch,
    policyTypeFilter,
    statusFilter,
    includeArchived,
    sortBy,
    sortOrder,
    policiesPage,
  ]);

  // Load selector policy list (up to 100 policies including archived for payment filtering)
  const loadAllPolicies = useCallback(async () => {
    try {
      const data = await api.insurance.listPolicies({
        includeArchived: true,
        sortBy: 'policyName',
        sortOrder: 'asc',
        page: 1,
        limit: 100,
      });
      setAllPolicies(data.items);
    } catch {
      // Non-blocking selector fallback
    }
  }, []);

  // Load renewals
  const loadRenewals = useCallback(async () => {
    setIsRenewalsLoading(true);
    setRenewalsError(null);
    try {
      const data = await api.insurance.getRenewals(renewalWindowDays);
      setRenewals(data);
    } catch (err: unknown) {
      setRenewalsError(formatInsuranceApiError(err, 'Failed to load insurance renewals.'));
    } finally {
      setIsRenewalsLoading(false);
    }
  }, [renewalWindowDays]);

  // Load payments ledger
  const loadPayments = useCallback(async () => {
    if (
      paymentsFilters.startDate &&
      paymentsFilters.endDate &&
      paymentsFilters.endDate < paymentsFilters.startDate
    ) {
      return;
    }
    setIsPaymentsLoading(true);
    setPaymentsError(null);
    try {
      const data = await api.insurance.listPayments({
        policyId: paymentsFilters.policyId || undefined,
        paymentMethod: paymentsFilters.paymentMethod || undefined,
        startDate: paymentsFilters.startDate || undefined,
        endDate: paymentsFilters.endDate || undefined,
        page: paymentsFilters.page,
        limit: 15,
      });
      setPaymentsResult(data);
    } catch (err: unknown) {
      setPaymentsError(formatInsuranceApiError(err, 'Failed to load premium payments.'));
    } finally {
      setIsPaymentsLoading(false);
    }
  }, [paymentsFilters]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    loadPolicies();
  }, [loadPolicies]);

  useEffect(() => {
    loadAllPolicies();
  }, [loadAllPolicies]);

  useEffect(() => {
    if (activeTab === 'renewals') {
      loadRenewals();
    }
  }, [activeTab, loadRenewals]);

  useEffect(() => {
    if (activeTab === 'payments') {
      loadPayments();
    }
  }, [activeTab, loadPayments]);

  const refreshAllAfterMutation = useCallback(() => {
    setDetailRefreshToken((prev) => prev + 1);
    void loadDashboard();
    void loadPolicies();
    void loadAllPolicies();
    if (activeTab === 'renewals' || renewals !== null) {
      void loadRenewals();
    }
    if (activeTab === 'payments' || paymentsResult !== null) {
      void loadPayments();
    }
  }, [
    activeTab,
    renewals,
    paymentsResult,
    loadDashboard,
    loadPolicies,
    loadAllPolicies,
    loadRenewals,
    loadPayments,
  ]);

  // Action handlers
  const handleOpenCreatePolicy = () => {
    setEditingPolicy(null);
    setIsPolicyFormOpen(true);
  };

  const handleOpenEditPolicy = (policy: InsurancePolicy) => {
    setEditingPolicy(policy);
    setIsPolicyFormOpen(true);
  };

  const handleOpenAmendTerm = (policy: InsurancePolicy) => {
    setAmendingPolicy(policy);
  };

  const handleOpenRenewPolicy = (policy: InsurancePolicy) => {
    setRenewingPolicy(policy);
  };

  const handleOpenRecordPayment = (
    policy: InsurancePolicy | null = null,
    terms?: InsurancePolicyTerm[]
  ) => {
    setPaymentTargetPolicy(policy);
    setPaymentTargetTerms(terms);
    setIsPaymentModalOpen(true);
  };

  const handleRestorePolicy = async (policy: InsurancePolicy) => {
    if (restoringPolicyId) return;
    setRestoringPolicyId(policy.id);
    try {
      await api.insurance.restorePolicy(policy.id);
      toastSuccess(`"${policy.policyName}" restored successfully.`);
      refreshAllAfterMutation();
    } catch (err: unknown) {
      toastError(formatInsuranceApiError(err, 'Failed to restore policy.'));
    } finally {
      setRestoringPolicyId(null);
    }
  };

  const handleConfirmArchive = async () => {
    if (!archiveTarget || isConfirmActionLoading) return;
    setIsConfirmActionLoading(true);
    try {
      await api.insurance.archivePolicy(archiveTarget.id);
      toastSuccess(`"${archiveTarget.policyName}" archived.`);
      setArchiveTarget(null);
      refreshAllAfterMutation();
    } catch (err: unknown) {
      toastError(formatInsuranceApiError(err, 'Failed to archive policy.'));
    } finally {
      setIsConfirmActionLoading(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || isConfirmActionLoading) return;
    setIsConfirmActionLoading(true);
    try {
      const res = await api.insurance.deletePolicy(deleteTarget.id, 'delete');
      const deletedId = deleteTarget.id;
      toastSuccess(
        res.message ||
          (res.action === 'ARCHIVED'
            ? `"${deleteTarget.policyName}" archived to preserve history.`
            : `"${deleteTarget.policyName}" deleted permanently.`)
      );
      setDeleteTarget(null);
      if (detailPolicyId === deletedId && res.action === 'DELETED') {
        setDetailPolicyId(null);
      }
      refreshAllAfterMutation();
    } catch (err: unknown) {
      toastError(formatInsuranceApiError(err, 'Failed to delete policy.'));
    } finally {
      setIsConfirmActionLoading(false);
    }
  };

  const handleNavigateFromDashboard = (target: 'policies' | 'renewals' | 'payments') => {
    if (target === 'policies') {
      setActiveTab('overview');
      policiesSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      setActiveTab(target);
    }
  };

  const handleResetPolicyFilters = () => {
    setSearchInput('');
    setDebouncedSearch('');
    setPolicyTypeFilter('');
    setStatusFilter('');
    setIncludeArchived(false);
    setSortBy('renewalDate');
    setSortOrder('asc');
    setPoliciesPage(1);
  };

  const hasActivePolicyFilters = Boolean(
    searchInput.trim() || policyTypeFilter || statusFilter || includeArchived
  );

  const renewalAttentionCount = useMemo(() => {
    if (!dashboard) return 0;
    return (
      dashboard.upcomingRenewalsCount +
      dashboard.overdueRenewalsCount +
      dashboard.expiredPoliciesCount +
      dashboard.lapsedPoliciesCount
    );
  }, [dashboard]);

  const hasActiveEligiblePolicies = useMemo(
    () => allPolicies.some((p) => p.isActive && p.status !== 'ARCHIVED'),
    [allPolicies]
  );

  const policyItems = policiesResult?.items ?? [];
  const totalPolicies = policiesResult?.total ?? 0;
  const totalPolicyPages = policiesResult?.totalPages ?? 1;

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header Banner */}
      <Card variant="default" padding="md" radius="2xl">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-2xl bg-violet-500/10 border border-violet-500/20 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5 text-violet-600 dark:text-violet-400" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">
                Insurance Policies
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-400 mt-0.5">
                Track active coverage, policy term history, audited amendments, renewals, and premium payments.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => handleOpenRecordPayment(null)}
              disabled={!hasActiveEligiblePolicies}
              leftIcon={<CreditCard className="w-4 h-4" />}
            >
              Record Payment
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={handleOpenCreatePolicy}
              leftIcon={<Plus className="w-4 h-4" />}
            >
              Add Policy
            </Button>
          </div>
        </div>

        {/* Workspace Navigation Tabs */}
        <div
          className="mt-5 pt-4 border-t border-slate-200 dark:border-white/[0.08] flex flex-wrap items-center gap-2"
          role="tablist"
          aria-label="Insurance sections"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'overview'}
            onClick={() => setActiveTab('overview')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-sm font-medium transition-colors ${
              activeTab === 'overview'
                ? 'bg-violet-500/15 text-violet-700 dark:text-violet-300 border border-violet-500/25'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-white/[0.04] border border-transparent'
            }`}
          >
            <LayoutGrid className="w-4 h-4" />
            Overview &amp; Policies
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'renewals'}
            onClick={() => setActiveTab('renewals')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-sm font-medium transition-colors ${
              activeTab === 'renewals'
                ? 'bg-violet-500/15 text-violet-700 dark:text-violet-300 border border-violet-500/25'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-white/[0.04] border border-transparent'
            }`}
          >
            <CalendarClock className="w-4 h-4" />
            Renewals
            {renewalAttentionCount > 0 && (
              <Badge variant="warning" className="ml-0.5 tabular-nums">
                {renewalAttentionCount}
              </Badge>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'payments'}
            onClick={() => setActiveTab('payments')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-sm font-medium transition-colors ${
              activeTab === 'payments'
                ? 'bg-violet-500/15 text-violet-700 dark:text-violet-300 border border-violet-500/25'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-white/[0.04] border border-transparent'
            }`}
          >
            <Receipt className="w-4 h-4" />
            Payment History
          </button>
        </div>
      </Card>

      {/* TAB 1: OVERVIEW & POLICIES */}
      {activeTab === 'overview' && (
        <div className="space-y-6">
          <InsuranceDashboardSection
            dashboard={dashboard}
            isLoading={isDashboardLoading}
            error={dashboardError}
            currency={currency}
            renewalWindowDays={renewalWindowDays}
            onChangeRenewalWindow={setRenewalWindowDays}
            onRetry={loadDashboard}
            onViewPolicy={(id) => setDetailPolicyId(id)}
            onRenewPolicy={handleOpenRenewPolicy}
            onNavigateTab={handleNavigateFromDashboard}
            onCreatePolicy={handleOpenCreatePolicy}
          />

          {/* Policy Directory Section */}
          <div ref={policiesSectionRef} className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Policy Directory
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {totalPolicies} {totalPolicies === 1 ? 'policy' : 'policies'} matching current filters
                </p>
              </div>
              {hasActivePolicyFilters && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleResetPolicyFilters}
                  leftIcon={<X className="w-3.5 h-3.5" />}
                >
                  Reset Filters
                </Button>
              )}
            </div>

            {/* Filter & Sort Controls */}
            <Card variant="default" padding="sm" radius="2xl">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
                <div className="lg:col-span-4">
                  <Input
                    label="Search Policies"
                    placeholder="Name, provider, number, or member..."
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    leftIcon={<Search className="w-4 h-4" />}
                  />
                </div>

                <div className="lg:col-span-2">
                  <Select
                    label="Type"
                    value={policyTypeFilter}
                    onChange={(e) => {
                      setPolicyTypeFilter(e.target.value as '' | InsurancePolicyType);
                      setPoliciesPage(1);
                    }}
                    options={[
                      { value: '', label: 'All Types' },
                      ...INSURANCE_POLICY_TYPE_OPTIONS,
                    ]}
                  />
                </div>

                <div className="lg:col-span-2">
                  <Select
                    label="Effective Status"
                    value={statusFilter}
                    onChange={(e) => {
                      const nextStatus = e.target.value as '' | InsuranceEffectiveStatus;
                      setStatusFilter(nextStatus);
                      if (nextStatus === 'ARCHIVED') {
                        setIncludeArchived(true);
                      }
                      setPoliciesPage(1);
                    }}
                    options={EFFECTIVE_STATUS_FILTER_OPTIONS}
                  />
                </div>

                <div className="lg:col-span-2">
                  <Select
                    label="Sort By"
                    value={sortBy}
                    onChange={(e) => {
                      setSortBy(e.target.value as InsurancePolicySortBy);
                      setPoliciesPage(1);
                    }}
                    options={SORT_BY_OPTIONS}
                  />
                </div>

                <div className="lg:col-span-2 flex items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
                      setPoliciesPage(1);
                    }}
                    leftIcon={<ArrowUpDown className="w-3.5 h-3.5" />}
                    className="w-full"
                    title="Toggle sort direction"
                  >
                    {sortOrder === 'asc' ? 'Asc' : 'Desc'}
                  </Button>
                </div>
              </div>

              <div className="mt-3 pt-3 border-t border-slate-200/80 dark:border-white/[0.06] flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={includeArchived || statusFilter === 'ARCHIVED'}
                    disabled={statusFilter === 'ARCHIVED'}
                    onChange={(e) => {
                      setIncludeArchived(e.target.checked);
                      setPoliciesPage(1);
                    }}
                    className="rounded border-slate-300 dark:border-white/20 text-violet-600 focus:ring-violet-500"
                  />
                  Include archived policies
                </label>

                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Manual status is preserved separately from computed expiry status.
                </span>
              </div>
            </Card>

            {/* Policy List States */}
            {policiesError && !policiesResult ? (
              <Card variant="error" padding="lg" radius="2xl">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <h4 className="text-sm font-semibold text-rose-700 dark:text-rose-400">
                      Unable to load policies
                    </h4>
                    <p className="text-sm text-rose-600 dark:text-rose-300 mt-0.5">
                      {policiesError}
                    </p>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={loadPolicies}
                    leftIcon={<RefreshCw className="w-4 h-4" />}
                  >
                    Retry
                  </Button>
                </div>
              </Card>
            ) : isPoliciesLoading && !policiesResult ? (
              <div className="space-y-3" aria-busy="true" aria-label="Loading policies">
                {[1, 2, 3].map((idx) => (
                  <Card key={idx} variant="skeleton" padding="md" radius="2xl" className="h-20">
                    <div className="h-4 w-56 rounded bg-slate-200 dark:bg-white/[0.08] mb-2" />
                    <div className="h-3 w-80 rounded bg-slate-200 dark:bg-white/[0.06]" />
                  </Card>
                ))}
              </div>
            ) : policyItems.length === 0 ? (
              <Card variant="default" padding="lg" radius="2xl">
                <EmptyState
                  icon={<ShieldCheck className="w-6 h-6" />}
                  title={
                    hasActivePolicyFilters
                      ? 'No policies match your filters'
                      : 'No insurance policies yet'
                  }
                  description={
                    hasActivePolicyFilters
                      ? 'Try clearing your search, policy type, or status filters.'
                      : 'Add your first insurance policy to start tracking coverage terms, renewals, and payments.'
                  }
                  action={
                    hasActivePolicyFilters ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={handleResetPolicyFilters}
                        leftIcon={<X className="w-4 h-4" />}
                      >
                        Reset Filters
                      </Button>
                    ) : (
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={handleOpenCreatePolicy}
                        leftIcon={<Plus className="w-4 h-4" />}
                      >
                        Add Policy
                      </Button>
                    )
                  }
                />
              </Card>
            ) : (
              <Card variant="default" padding="none" radius="2xl" className="overflow-hidden">
                {/* Desktop Table */}
                <div className="hidden xl:block overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-white/[0.08] bg-slate-50/80 dark:bg-white/[0.02] text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        <th className="py-3 px-4">Policy &amp; Provider</th>
                        <th className="py-3 px-4">Type &amp; Members</th>
                        <th className="py-3 px-4 text-right">Coverage &amp; Premium</th>
                        <th className="py-3 px-4">Term Dates</th>
                        <th className="py-3 px-4">Status</th>
                        <th className="py-3 px-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/80 dark:divide-white/[0.06] text-sm">
                      {policyItems.map((policy) => {
                        const effBadge = getEffectiveStatusBadge(policy.effectiveStatus);
                        const isArchived = policy.status === 'ARCHIVED' || !policy.isActive;
                        const isCancelled = policy.status === 'CANCELLED';
                        const canDelete = canPermanentlyDeletePolicy(policy);

                        return (
                          <tr
                            key={policy.id}
                            className="hover:bg-slate-50 dark:hover:bg-white/[0.02] transition-colors"
                          >
                            <td className="py-3.5 px-4 align-top">
                              <div className="flex items-start gap-2">
                                <div className="min-w-0">
                                  <button
                                    type="button"
                                    onClick={() => setDetailPolicyId(policy.id)}
                                    className="font-semibold text-slate-900 dark:text-white hover:text-violet-600 dark:hover:text-violet-400 text-left transition-colors"
                                  >
                                    {policy.policyName}
                                  </button>
                                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                                    {policy.provider} ·{' '}
                                    <span className="font-mono text-slate-600 dark:text-slate-300">
                                      {policy.policyNumber}
                                    </span>
                                  </p>
                                  {policy.isCurrentTermLocked && (
                                    <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400 mt-1">
                                      <Lock className="w-3 h-3" />
                                      Current term locked ({policy.currentTermPaymentCount}{' '}
                                      {policy.currentTermPaymentCount === 1 ? 'payment' : 'payments'})
                                    </span>
                                  )}
                                </div>
                              </div>
                            </td>

                            <td className="py-3.5 px-4 align-top">
                              <Badge variant="violet">
                                {INSURANCE_POLICY_TYPE_LABELS[policy.policyType]}
                              </Badge>
                              <p
                                className="text-xs text-slate-600 dark:text-slate-400 mt-1.5 max-w-[190px] truncate"
                                title={policy.insuredMembers || undefined}
                              >
                                {policy.insuredMembers || 'Not specified'}
                              </p>
                            </td>

                            <td className="py-3.5 px-4 align-top text-right tabular-nums">
                              <p className="font-semibold text-slate-900 dark:text-white">
                                {formatCurrency(policy.sumInsured, currency)}
                              </p>
                              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                                {formatCurrency(policy.premiumAmount, currency)} /{' '}
                                {INSURANCE_FREQUENCY_LABELS[policy.premiumFrequency]}
                              </p>
                            </td>

                            <td className="py-3.5 px-4 align-top text-xs tabular-nums">
                              <p className="text-slate-700 dark:text-slate-300">
                                {formatCalendarDate(policy.startDate)} →{' '}
                                {formatCalendarDate(policy.endDate)}
                              </p>
                              <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                                Renewal: <span className="font-medium text-slate-700 dark:text-slate-200">{formatCalendarDate(policy.renewalDate)}</span>
                              </p>
                            </td>

                            <td className="py-3.5 px-4 align-top">
                              <div className="flex flex-col items-start gap-1">
                                <Badge variant={effBadge.variant}>{effBadge.label}</Badge>
                                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                  Stored: {getStoredStatusLabel(policy.status)}
                                </span>
                              </div>
                            </td>

                            <td className="py-3.5 px-4 align-top">
                              <div className="flex items-center justify-end gap-1 flex-wrap">
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  iconOnly
                                  onClick={() => setDetailPolicyId(policy.id)}
                                  title="View policy details"
                                  aria-label={`View details for ${policy.policyName}`}
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                </Button>

                                {!isArchived && (
                                  <>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      iconOnly
                                      onClick={() => handleOpenEditPolicy(policy)}
                                      title={
                                        policy.isCurrentTermLocked
                                          ? 'Edit policy metadata'
                                          : 'Edit policy'
                                      }
                                      aria-label={`Edit ${policy.policyName}`}
                                    >
                                      <Edit2 className="w-3.5 h-3.5" />
                                    </Button>

                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      iconOnly
                                      onClick={() => handleOpenAmendTerm(policy)}
                                      title="Amend current term"
                                      aria-label={`Amend term for ${policy.policyName}`}
                                    >
                                      <FileEdit className="w-3.5 h-3.5" />
                                    </Button>

                                    {!isCancelled && (
                                      <Button
                                        variant="ghost"
                                        size="sm"
                                        iconOnly
                                        onClick={() => handleOpenRenewPolicy(policy)}
                                        title={
                                          policy.status === 'LAPSED'
                                            ? 'Reinstate and renew policy'
                                            : 'Renew policy'
                                        }
                                        aria-label={`Renew ${policy.policyName}`}
                                      >
                                        <RotateCw className="w-3.5 h-3.5" />
                                      </Button>
                                    )}

                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      iconOnly
                                      onClick={() => handleOpenRecordPayment(policy)}
                                      title="Record premium payment"
                                      aria-label={`Record payment for ${policy.policyName}`}
                                    >
                                      <CreditCard className="w-3.5 h-3.5" />
                                    </Button>

                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      iconOnly
                                      onClick={() => setArchiveTarget(policy)}
                                      title="Archive policy"
                                      aria-label={`Archive ${policy.policyName}`}
                                    >
                                      <Archive className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                                    </Button>
                                  </>
                                )}

                                {isArchived && (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    iconOnly
                                    onClick={() => handleRestorePolicy(policy)}
                                    disabled={restoringPolicyId === policy.id}
                                    title="Restore policy"
                                    aria-label={`Restore ${policy.policyName}`}
                                  >
                                    <RotateCcw className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                                  </Button>
                                )}

                                {canDelete && (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    iconOnly
                                    onClick={() => setDeleteTarget(policy)}
                                    title="Delete unused policy permanently"
                                    aria-label={`Delete ${policy.policyName}`}
                                  >
                                    <Trash2 className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
                                  </Button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile & Tablet Cards */}
                <div className="xl:hidden divide-y divide-slate-200/80 dark:divide-white/[0.06]">
                  {policyItems.map((policy) => {
                    const effBadge = getEffectiveStatusBadge(policy.effectiveStatus);
                    const isArchived = policy.status === 'ARCHIVED' || !policy.isActive;
                    const isCancelled = policy.status === 'CANCELLED';
                    const canDelete = canPermanentlyDeletePolicy(policy);

                    return (
                      <div key={policy.id} className="p-4 space-y-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <button
                              type="button"
                              onClick={() => setDetailPolicyId(policy.id)}
                              className="text-sm font-bold text-slate-900 dark:text-white hover:text-violet-600 dark:hover:text-violet-400 text-left"
                            >
                              {policy.policyName}
                            </button>
                            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                              {policy.provider} ·{' '}
                              <span className="font-mono">{policy.policyNumber}</span>
                            </p>
                          </div>
                          <div className="flex flex-col items-end gap-1 shrink-0">
                            <Badge variant={effBadge.variant}>{effBadge.label}</Badge>
                            <span className="text-[11px] text-slate-500 dark:text-slate-400">
                              Stored: {getStoredStatusLabel(policy.status)}
                            </span>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <Badge variant="violet">
                            {INSURANCE_POLICY_TYPE_LABELS[policy.policyType]}
                          </Badge>
                          <span className="text-slate-600 dark:text-slate-400">
                            Insured: {policy.insuredMembers || 'Not specified'}
                          </span>
                          {policy.isCurrentTermLocked && (
                            <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400">
                              <Lock className="w-3 h-3" />
                              Term Locked
                            </span>
                          )}
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs tabular-nums p-3 rounded-xl bg-slate-50 dark:bg-white/[0.02] border border-slate-200/70 dark:border-white/[0.06]">
                          <div>
                            <p className="text-slate-500 dark:text-slate-400">Sum Insured</p>
                            <p className="font-semibold text-slate-900 dark:text-white mt-0.5">
                              {formatCurrency(policy.sumInsured, currency)}
                            </p>
                          </div>
                          <div>
                            <p className="text-slate-500 dark:text-slate-400">Premium</p>
                            <p className="font-semibold text-slate-900 dark:text-white mt-0.5">
                              {formatCurrency(policy.premiumAmount, currency)} /{' '}
                              {INSURANCE_FREQUENCY_LABELS[policy.premiumFrequency]}
                            </p>
                          </div>
                          <div>
                            <p className="text-slate-500 dark:text-slate-400">Term Period</p>
                            <p className="font-medium text-slate-800 dark:text-slate-200 mt-0.5">
                              {formatCalendarDate(policy.startDate)} –{' '}
                              {formatCalendarDate(policy.endDate)}
                            </p>
                          </div>
                          <div>
                            <p className="text-slate-500 dark:text-slate-400">Renewal Date</p>
                            <p className="font-semibold text-slate-900 dark:text-white mt-0.5">
                              {formatCalendarDate(policy.renewalDate)}
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => setDetailPolicyId(policy.id)}
                            leftIcon={<Eye className="w-3.5 h-3.5" />}
                          >
                            Details
                          </Button>

                          {!isArchived && (
                            <>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleOpenEditPolicy(policy)}
                                leftIcon={<Edit2 className="w-3.5 h-3.5" />}
                              >
                                {policy.isCurrentTermLocked ? 'Metadata' : 'Edit'}
                              </Button>

                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleOpenAmendTerm(policy)}
                                leftIcon={<FileEdit className="w-3.5 h-3.5" />}
                              >
                                Amend
                              </Button>

                              {!isCancelled && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => handleOpenRenewPolicy(policy)}
                                  leftIcon={<RotateCw className="w-3.5 h-3.5" />}
                                >
                                  {policy.status === 'LAPSED' ? 'Reinstate' : 'Renew'}
                                </Button>
                              )}

                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleOpenRecordPayment(policy)}
                                leftIcon={<CreditCard className="w-3.5 h-3.5" />}
                              >
                                Pay
                              </Button>

                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => setArchiveTarget(policy)}
                                leftIcon={<Archive className="w-3.5 h-3.5" />}
                              >
                                Archive
                              </Button>
                            </>
                          )}

                          {isArchived && (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => handleRestorePolicy(policy)}
                              isLoading={restoringPolicyId === policy.id}
                              leftIcon={<RotateCcw className="w-3.5 h-3.5" />}
                            >
                              Restore
                            </Button>
                          )}

                          {canDelete && (
                            <Button
                              variant="danger"
                              size="sm"
                              onClick={() => setDeleteTarget(policy)}
                              leftIcon={<Trash2 className="w-3.5 h-3.5" />}
                            >
                              Delete
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Pagination Bar */}
                {totalPolicyPages > 1 && (
                  <div className="px-4 py-3 border-t border-slate-200 dark:border-white/[0.08] flex items-center justify-between gap-3 bg-slate-50/60 dark:bg-white/[0.01]">
                    <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      Page {policiesPage} of {totalPolicyPages} · {totalPolicies} policies
                    </p>
                    <div className="flex items-center gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={policiesPage <= 1 || isPoliciesLoading}
                        onClick={() => setPoliciesPage((p) => Math.max(1, p - 1))}
                        leftIcon={<ChevronLeft className="w-3.5 h-3.5" />}
                      >
                        Prev
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={policiesPage >= totalPolicyPages || isPoliciesLoading}
                        onClick={() => setPoliciesPage((p) => Math.min(totalPolicyPages, p + 1))}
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
        </div>
      )}

      {/* TAB 2: RENEWALS */}
      {activeTab === 'renewals' && (
        <InsuranceRenewalsSection
          renewals={renewals}
          isLoading={isRenewalsLoading}
          error={renewalsError}
          currency={currency}
          windowDays={renewalWindowDays}
          onChangeWindowDays={setRenewalWindowDays}
          onRetry={loadRenewals}
          onViewPolicy={(id) => setDetailPolicyId(id)}
          onRenewPolicy={handleOpenRenewPolicy}
        />
      )}

      {/* TAB 3: PAYMENTS */}
      {activeTab === 'payments' && (
        <InsurancePaymentsSection
          paymentsResult={paymentsResult}
          policies={allPolicies}
          filters={paymentsFilters}
          isLoading={isPaymentsLoading}
          error={paymentsError}
          currency={currency}
          onChangeFilters={(next) =>
            setPaymentsFilters((prev) => ({
              ...prev,
              ...next,
            }))
          }
          onResetFilters={() => setPaymentsFilters(INITIAL_PAYMENTS_FILTERS)}
          onRetry={loadPayments}
          onViewPolicy={(id) => setDetailPolicyId(id)}
          onRecordPaymentClick={() => handleOpenRecordPayment(null)}
        />
      )}

      {/* MODALS */}
      <PolicyFormModal
        isOpen={isPolicyFormOpen}
        onClose={() => {
          setIsPolicyFormOpen(false);
          setEditingPolicy(null);
        }}
        policy={editingPolicy}
        onSuccess={(message) => {
          toastSuccess(message);
          setIsPolicyFormOpen(false);
          setEditingPolicy(null);
          refreshAllAfterMutation();
        }}
        onOpenAmendTerm={(policy) => {
          setIsPolicyFormOpen(false);
          setEditingPolicy(null);
          setAmendingPolicy(policy);
        }}
      />

      <PolicyDetailModal
        isOpen={Boolean(detailPolicyId)}
        policyId={detailPolicyId}
        refreshToken={detailRefreshToken}
        currency={currency}
        onClose={() => setDetailPolicyId(null)}
        onEdit={(policy) => handleOpenEditPolicy(policy)}
        onAmendTerm={(policy) => handleOpenAmendTerm(policy)}
        onRenew={(policy) => handleOpenRenewPolicy(policy)}
        onRecordPayment={(policy, terms) => handleOpenRecordPayment(policy, terms)}
        onArchive={(policy) => setArchiveTarget(policy)}
        onRestore={(policy) => handleRestorePolicy(policy)}
        onDelete={(policy) => setDeleteTarget(policy)}
      />

      <AmendTermModal
        isOpen={Boolean(amendingPolicy)}
        policy={amendingPolicy}
        onClose={() => setAmendingPolicy(null)}
        onSuccess={(message) => {
          toastSuccess(message);
          setAmendingPolicy(null);
          refreshAllAfterMutation();
        }}
      />

      <RenewPolicyModal
        isOpen={Boolean(renewingPolicy)}
        policy={renewingPolicy}
        onClose={() => setRenewingPolicy(null)}
        onSuccess={(_result, message) => {
          toastSuccess(message);
          setRenewingPolicy(null);
          refreshAllAfterMutation();
        }}
      />

      <RecordPaymentModal
        isOpen={isPaymentModalOpen}
        policy={paymentTargetPolicy}
        policies={allPolicies}
        terms={paymentTargetTerms}
        onClose={() => {
          setIsPaymentModalOpen(false);
          setPaymentTargetPolicy(null);
          setPaymentTargetTerms(undefined);
        }}
        onSuccess={(_result, message) => {
          toastSuccess(message);
          setIsPaymentModalOpen(false);
          setPaymentTargetPolicy(null);
          setPaymentTargetTerms(undefined);
          refreshAllAfterMutation();
        }}
      />

      <ConfirmationModal
        isOpen={Boolean(archiveTarget)}
        onClose={() => setArchiveTarget(null)}
        onConfirm={handleConfirmArchive}
        title="Archive Insurance Policy"
        actionType="ARCHIVE"
        confirmLabel="Archive Policy"
        isLoading={isConfirmActionLoading}
        message={
          archiveTarget ? (
            <span>
              Archive <strong>{archiveTarget.policyName}</strong> ({archiveTarget.policyNumber})?
              Historical policy terms, amendments, and payment records will be preserved and you can
              restore it at any time.
            </span>
          ) : (
            ''
          )
        }
      />

      <ConfirmationModal
        isOpen={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
        title="Delete Unused Policy Permanently"
        actionType="DELETE"
        confirmLabel="Delete Permanently"
        isLoading={isConfirmActionLoading}
        message={
          deleteTarget ? (
            <span>
              Permanently delete <strong>{deleteTarget.policyName}</strong> (
              {deleteTarget.policyNumber})? This policy has no payments, renewals, or amendments.
              This action cannot be undone.
            </span>
          ) : (
            ''
          )
        }
      />
    </div>
  );
};

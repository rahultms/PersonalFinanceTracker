import React, { useState, useEffect, useReducer, useRef, useCallback } from 'react';
import { SIPPlan } from '../../../types/index.ts';
import { Button } from '../../../components/common/Button.tsx';
import { Badge } from '../../../components/common/Badge.tsx';
import { Card } from '../../../components/common/Card.tsx';
import { PageHeroBanner } from '../../../components/common/PageHeroBanner.tsx';
import { EmptyState } from '../../../components/common/EmptyState.tsx';
import { ConfirmationModal } from '../../../components/common/ConfirmationModal.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { api } from '../../../services/api.ts';
import { formatCurrency, formatDate, formatUnitPrice } from '../../../utils/formatters.ts';
import { SIPModal } from '../components/SIPModal.tsx';
import {
  SIPManagementState,
  ExecuteAllFailureDetail,
  createInitialSipManagementState,
  sipManagementReducer,
  getSipStatusBadgeMeta,
  getSipAllowedActions,
  formatExecuteAllSummary,
} from '../utils/sipUiUtils.ts';
import {
  Calendar,
  Play,
  Pause,
  Plus,
  RefreshCw,
  Clock,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  TrendingUp,
  History,
  Loader2,
  Edit2,
  XCircle,
} from 'lucide-react';

interface SIPManagementViewProps {
  onNavigate?: (view: any) => void;
  onOpenTradeModal?: () => void;
}

export interface SIPManagementContentProps {
  state: SIPManagementState;
  activeTab: 'sips' | 'due' | 'history';
  statusFilter: string;
  isExecutingId: string | null;
  updatingStatusId: string | null;
  cancellingSipId: string | null;
  isExecutingAll: boolean;
  sipToCancel: SIPPlan | null;
  onNavigate?: (view: any) => void;
  onRefresh: () => void;
  onRetry: () => void;
  onOpenCreateModal: () => void;
  onOpenEditModal: (sip: SIPPlan) => void;
  onChangeTab: (tab: 'sips' | 'due' | 'history') => void;
  onChangeStatusFilter: (status: string) => void;
  onToggleStatus: (sip: SIPPlan, newStatus: 'ACTIVE' | 'PAUSED') => void;
  onRequestCancel: (sip: SIPPlan) => void;
  onCloseCancelModal: () => void;
  onConfirmCancel: () => void;
  onExecuteSIP: (sip: SIPPlan) => void;
  onExecuteAllDue: () => void;
}

export const SIPManagementContent: React.FC<SIPManagementContentProps> = ({
  state,
  activeTab,
  statusFilter,
  isExecutingId,
  updatingStatusId,
  cancellingSipId,
  isExecutingAll,
  sipToCancel,
  onNavigate,
  onRefresh,
  onRetry,
  onOpenCreateModal,
  onOpenEditModal,
  onChangeTab,
  onChangeStatusFilter,
  onToggleStatus,
  onRequestCancel,
  onCloseCancelModal,
  onConfirmCancel,
  onExecuteSIP,
  onExecuteAllDue,
}) => {
  const { sips, dueSips, executions, executionsTotal, isLoading, isRefreshing, hasLoadedOnce, errorMsg } =
    state;

  const filteredSips = sips.filter((s) => {
    if (statusFilter === 'ALL') return true;
    return s.status === statusFilter;
  });

  const activeSips = sips.filter((s) => s.status === 'ACTIVE');
  const monthlyTotal = activeSips.reduce((sum, s) => {
    const val = parseFloat(s.amount || '0');
    if (s.frequency === 'MONTHLY') return sum + val;
    if (s.frequency === 'QUARTERLY') return sum + val / 3;
    return sum + val;
  }, 0);

  const anyRowActionInFlight =
    isExecutingAll ||
    isExecutingId !== null ||
    updatingStatusId !== null ||
    cancellingSipId !== null;

  return (
    <div className="space-y-6">
      {/* Top Header & Metrics Banner */}
      <PageHeroBanner
        kicker="Automated Systematic Investing"
        title="SIP Management & Schedules"
        subtitle="Systematic investment plans, automated recurring orders, and due installment executions."
        actions={
          <div className="flex flex-wrap items-center gap-2.5">
            {onNavigate && (
              <Button
                id="btn-goto-portfolio"
                data-testid="btn-goto-portfolio"
                onClick={() => onNavigate('portfolio')}
                variant="heroGlass"
                size="sm"
                leftIcon={<TrendingUp className="w-3.5 h-3.5" />}
              >
                Portfolio
              </Button>
            )}

            <Button
              onClick={onRefresh}
              variant="heroGlass"
              size="sm"
              disabled={isLoading || isRefreshing}
              leftIcon={
                <RefreshCw
                  className={`w-3.5 h-3.5 ${isLoading || isRefreshing ? 'animate-spin' : ''}`}
                />
              }
            >
              Refresh
            </Button>

            <Button
              onClick={onOpenCreateModal}
              variant="heroPrimary"
              size="sm"
              leftIcon={<Plus className="w-4 h-4" />}
            >
              New SIP Plan
            </Button>
          </div>
        }
      />

      {/* Initial Loading State — never flash zero KPIs or EmptyState */}
      {isLoading && !hasLoadedOnce ? (
        <Card
          variant="default"
          padding="lg"
          radius="2xl"
          className="py-20 flex flex-col items-center justify-center text-slate-400"
        >
          <Loader2 className="w-8 h-8 animate-spin text-violet-500 mb-3" />
          <p className="text-sm font-medium">Loading SIP plans and schedules...</p>
        </Card>
      ) : errorMsg && !hasLoadedOnce ? (
        /* Initial Load Error State with Retry */
        <Card
          variant="error"
          padding="lg"
          radius="2xl"
          className="p-8 text-center space-y-4 max-w-xl mx-auto my-8"
        >
          <AlertCircle className="w-10 h-10 text-rose-500 dark:text-rose-400 mx-auto" />
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">
            Error loading SIP plans
          </h3>
          <p className="text-xs text-rose-700 dark:text-rose-300">{errorMsg}</p>
          <Button
            onClick={onRetry}
            variant="outline"
            size="sm"
            leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
          >
            Try Again
          </Button>
        </Card>
      ) : (
        <>
          {/* KPI Stats Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <Card variant="default" padding="sm" radius="2xl" className="flex items-center gap-3.5">
              <div className="w-10 h-10 rounded-[4px] bg-[#ECE9FE] text-[#5B3BFF] dark:bg-violet-500/15 dark:text-violet-400 flex items-center justify-center shrink-0">
                <Play className="w-4 h-4 fill-current" />
              </div>
              <div>
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Active SIP Plans
                </p>
                <h3 className="text-2xl font-extrabold font-mono tabular-nums text-slate-950 dark:text-white tracking-tight mt-0.5">
                  {activeSips.length}
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{sips.length} total registered</p>
              </div>
            </Card>

            <Card variant="default" padding="sm" radius="2xl" className="flex items-center gap-3.5">
              <div className="w-10 h-10 rounded-[4px] bg-[#E0F2FE] text-[#2563EB] dark:bg-sky-500/15 dark:text-sky-400 flex items-center justify-center shrink-0">
                <TrendingUp className="w-4 h-4" />
              </div>
              <div>
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Monthly Commitment
                </p>
                <h3 className="text-2xl font-extrabold font-mono tabular-nums text-slate-950 dark:text-white tracking-tight mt-0.5">
                  {formatCurrency(monthlyTotal)}
                </h3>
                <p className="text-[11px] font-semibold text-[#5B3BFF] dark:text-violet-400 mt-0.5">
                  Recurring investment
                </p>
              </div>
            </Card>

            <Card variant="default" padding="sm" radius="2xl" className="flex items-center gap-3.5">
              <div
                className={`w-10 h-10 rounded-[4px] flex items-center justify-center shrink-0 ${
                  dueSips.length > 0
                    ? 'bg-[#FEF3C7] text-[#B45309] dark:bg-amber-500/15 dark:text-amber-400'
                    : 'bg-[#D1FAE5] text-[#059669] dark:bg-emerald-500/15 dark:text-emerald-400'
                }`}
              >
                <Clock className="w-4 h-4" />
              </div>
              <div>
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Due for Execution
                </p>
                <h3 className="text-2xl font-extrabold font-mono tabular-nums text-slate-950 dark:text-white tracking-tight mt-0.5">
                  {dueSips.length}
                </h3>
                <p
                  className={`text-[11px] mt-0.5 font-semibold ${
                    dueSips.length > 0
                      ? 'text-[#B45309] dark:text-amber-400'
                      : 'text-[#059669] dark:text-emerald-400'
                  }`}
                >
                  {dueSips.length > 0 ? 'Ready to execute' : 'All schedules up to date'}
                </p>
              </div>
            </Card>

            <Card variant="default" padding="sm" radius="2xl" className="flex items-center gap-3.5">
              <div className="w-10 h-10 rounded-[4px] bg-[#EDE9FE] text-[#7C3AED] dark:bg-indigo-500/15 dark:text-indigo-400 flex items-center justify-center shrink-0">
                <History className="w-4 h-4" />
              </div>
              <div>
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Executed Transactions
                </p>
                <h3 className="text-2xl font-extrabold font-mono tabular-nums text-slate-950 dark:text-white tracking-tight mt-0.5">
                  {executionsTotal}
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Historical orders</p>
              </div>
            </Card>
          </div>

          {/* Due SIPs Alert Banner */}
          {dueSips.length > 0 && (
            <div className="p-4 sm:p-5 rounded-[4px] bg-amber-50 dark:bg-[#0F1118] dark:bg-gradient-to-r dark:from-amber-500/15 dark:via-orange-500/10 dark:to-transparent border border-amber-300 dark:border-amber-500/30 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-md shadow-amber-500/5">
              <div className="flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-[4px] bg-amber-500/20 border border-amber-500/30 flex items-center justify-center text-amber-600 dark:text-amber-400 shrink-0 mt-0.5 sm:mt-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                    {dueSips.length} SIP Installment{dueSips.length > 1 ? 's' : ''} Due for
                    Execution
                    <Badge variant="warning" size="sm">
                      Action Required
                    </Badge>
                  </h4>
                  <p className="text-xs text-amber-900 dark:text-slate-300 mt-0.5">
                    Installment schedules have matured for today. Click below to execute orders and
                    allocate holding units.
                  </p>
                </div>
              </div>

              <Button
                onClick={onExecuteAllDue}
                disabled={anyRowActionInFlight}
                leftIcon={
                  isExecutingAll ? (
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  ) : (
                    <Play className="w-4 h-4 fill-current" />
                  )
                }
                className="w-full sm:w-auto bg-amber-500 hover:bg-amber-400 text-black font-semibold shadow-md shadow-amber-500/20 shrink-0"
              >
                {isExecutingAll ? 'Executing...' : `Execute All Due (${dueSips.length})`}
              </Button>
            </div>
          )}

          {/* Tabs & Navigation */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200/90 dark:border-white/[0.08] pb-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onChangeTab('sips')}
                className={`px-3.5 py-1.5 rounded-[4px] text-xs font-semibold transition-colors cursor-pointer ${
                  activeTab === 'sips'
                    ? 'bg-[#ECE9FE] text-[#5B3BFF] font-bold dark:bg-violet-600/20 dark:text-violet-300'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/[0.04]'
                }`}
              >
                SIP Plans ({sips.length})
              </button>

              <button
                type="button"
                onClick={() => onChangeTab('due')}
                className={`px-3.5 py-1.5 rounded-[4px] text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1.5 ${
                  activeTab === 'due'
                    ? 'bg-[#FEF3C7] text-[#B45309] font-bold dark:bg-amber-500/20 dark:text-amber-300'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/[0.04]'
                }`}
              >
                Due Installments
                {dueSips.length > 0 && (
                  <span className="w-4 h-4 rounded-[4px] bg-amber-500 text-black text-[10px] font-bold flex items-center justify-center">
                    {dueSips.length}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => onChangeTab('history')}
                className={`px-3.5 py-1.5 rounded-[4px] text-xs font-semibold transition-colors cursor-pointer ${
                  activeTab === 'history'
                    ? 'bg-[#ECE9FE] text-[#5B3BFF] font-bold dark:bg-violet-600/20 dark:text-violet-300'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/[0.04]'
                }`}
              >
                Execution History ({executionsTotal})
              </button>
            </div>

            {activeTab === 'sips' && (
              <div className="flex items-center gap-2">
                <span className="text-xs text-slate-500 dark:text-slate-400">Filter:</span>
                <select
                  aria-label="Filter SIP plans by status"
                  value={statusFilter}
                  onChange={(e) => onChangeStatusFilter(e.target.value)}
                  className="px-3 py-1.5 rounded-[4px] bg-[#F9FAFC] dark:bg-[#141724] border border-slate-200 dark:border-white/[0.08] text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:border-violet-500 cursor-pointer"
                >
                  <option value="ALL">All Status</option>
                  <option value="ACTIVE">Active Only</option>
                  <option value="PAUSED">Paused Only</option>
                  <option value="COMPLETED">Completed</option>
                  <option value="CANCELLED">Cancelled</option>
                </select>
              </div>
            )}
          </div>

          {/* Tab 1: SIP Plans List */}
          {activeTab === 'sips' && (
            <>
              {filteredSips.length === 0 ? (
                <EmptyState
                  icon={<Calendar className="w-6 h-6 text-violet-600 dark:text-violet-400" />}
                  title="No SIP Plans Found"
                  description={
                    statusFilter === 'ALL'
                      ? 'Schedule automated recurring investments in Mutual Funds, Stocks, or ETFs.'
                      : `No SIP plans found with status "${statusFilter}".`
                  }
                  action={
                    <Button
                      onClick={onOpenCreateModal}
                      leftIcon={<Plus className="w-4 h-4" />}
                      className="bg-violet-600 hover:bg-violet-500"
                    >
                      Create First SIP Plan
                    </Button>
                  }
                />
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                  {filteredSips.map((sip) => {
                    const isDue = dueSips.some((d) => d.id === sip.id);
                    const badgeMeta = getSipStatusBadgeMeta(sip.status, isDue);
                    const allowed = getSipAllowedActions(sip.status, isDue);

                    const isExecuting = isExecutingId === sip.id;
                    const isUpdatingStatus = updatingStatusId === sip.id;
                    const isCancelling = cancellingSipId === sip.id;
                    const isSipBusy =
                      isExecutingAll || isExecuting || isUpdatingStatus || isCancelling;

                    return (
                      <Card
                        key={sip.id}
                        variant="interactive"
                        padding="md"
                        radius="2xl"
                        className={`flex flex-col justify-between ${
                          isDue
                            ? 'border-amber-400 dark:border-amber-500/40 ring-1 ring-amber-400/20'
                            : ''
                        }`}
                      >
                        <div>
                          {/* Card Header */}
                          <div className="flex items-start justify-between gap-2 mb-3">
                            <div>
                              <h3 className="font-bold text-slate-950 dark:text-white text-base leading-tight">
                                {sip.instrumentName}
                              </h3>
                              <div className="flex items-center gap-1.5 mt-1">
                                <Badge variant="secondary" size="sm">
                                  {sip.instrumentType}
                                </Badge>
                                {sip.symbol && (
                                  <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                                    {sip.symbol}
                                  </span>
                                )}
                              </div>
                            </div>

                            <Badge variant={badgeMeta.variant} size="sm">
                              {badgeMeta.label}
                            </Badge>
                          </div>

                          {/* Amount & Account */}
                          <Card
                            variant="subtle"
                            padding="none"
                            radius="xl"
                            className="p-3.5 space-y-2 mb-4"
                          >
                            <div className="flex items-center justify-between">
                              <span className="text-xs text-slate-500 dark:text-slate-400">
                                Installment Amount:
                              </span>
                              <span className="text-sm font-bold font-mono text-slate-950 dark:text-white">
                                {formatCurrency(sip.amount)}
                              </span>
                            </div>
                            <div className="flex items-center justify-between">
                              <span className="text-xs text-slate-500 dark:text-slate-400">
                                Frequency:
                              </span>
                              <span className="text-xs font-semibold text-[#5B3BFF] dark:text-violet-400">
                                {sip.frequency}
                                {sip.dayOfMonth ? ` (Day ${sip.dayOfMonth})` : ''}
                              </span>
                            </div>
                            <div className="flex items-center justify-between">
                              <span className="text-xs text-slate-500 dark:text-slate-400">
                                Demat / Platform:
                              </span>
                              <span className="text-xs font-semibold text-slate-900 dark:text-slate-200">
                                {sip.accountName}
                              </span>
                            </div>
                            {sip.sourceAccountName && (
                              <div className="flex items-center justify-between">
                                <span className="text-xs text-slate-500 dark:text-slate-400">
                                  Source Bank:
                                </span>
                                <span className="text-xs font-semibold text-slate-900 dark:text-slate-200">
                                  {sip.sourceAccountName}
                                </span>
                              </div>
                            )}
                          </Card>

                          {/* Schedule Timeline */}
                          <div className="space-y-1.5 text-xs text-slate-500 dark:text-slate-400 mb-4">
                            <div className="flex items-center justify-between">
                              <span>Next Due Date:</span>
                              <span
                                className={`font-bold ${
                                  isDue
                                    ? 'text-amber-600 dark:text-amber-400'
                                    : 'text-slate-950 dark:text-slate-100'
                                }`}
                              >
                                {sip.nextDueDate ? formatDate(sip.nextDueDate) : 'N/A'}
                              </span>
                            </div>
                            <div className="flex items-center justify-between text-[11px]">
                              <span>Started:</span>
                              <span className="text-slate-600 dark:text-slate-300">{formatDate(sip.startDate)}</span>
                            </div>
                            {sip.endDate && (
                              <div className="flex items-center justify-between text-[11px]">
                                <span>Ends:</span>
                                <span className="text-slate-600 dark:text-slate-300">{formatDate(sip.endDate)}</span>
                              </div>
                            )}
                            {sip.notes && (
                              <p className="text-[11px] text-slate-500 italic mt-1 truncate">
                                "{sip.notes}"
                              </p>
                            )}
                          </div>
                        </div>

                        {/* Actions */}
                        <div className="pt-3 border-t border-slate-200/80 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-2">
                          {allowed.isTerminal ? (
                            <span className="text-[11px] text-slate-500 dark:text-slate-400 italic">
                              {sip.status === 'COMPLETED'
                                ? 'Plan completed — no further actions'
                                : 'Plan cancelled — terminal state'}
                            </span>
                          ) : (
                            <>
                              <div className="flex flex-wrap items-center gap-2">
                                {allowed.canPause && (
                                  <button
                                    type="button"
                                    disabled={isSipBusy}
                                    onClick={() => onToggleStatus(sip, 'PAUSED')}
                                    className="inline-flex items-center gap-1.5 px-2 py-1 rounded-[4px] text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-white/[0.06] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
                                    title="Pause SIP"
                                    aria-label={`Pause SIP for ${sip.instrumentName}`}
                                  >
                                    <Pause className="w-3.5 h-3.5" />
                                    <span>Pause</span>
                                  </button>
                                )}

                                {allowed.canResume && (
                                  <button
                                    type="button"
                                    disabled={isSipBusy}
                                    onClick={() => onToggleStatus(sip, 'ACTIVE')}
                                    className="inline-flex items-center gap-1.5 px-2 py-1 rounded-[4px] text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-[#059669] dark:hover:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-500/10 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
                                    title="Resume SIP"
                                    aria-label={`Resume SIP for ${sip.instrumentName}`}
                                  >
                                    <Play className="w-3.5 h-3.5" />
                                    <span>Resume</span>
                                  </button>
                                )}

                                {allowed.canEdit && (
                                  <button
                                    type="button"
                                    disabled={isSipBusy}
                                    onClick={() => onOpenEditModal(sip)}
                                    className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-white/[0.06] disabled:opacity-40 disabled:cursor-not-allowed rounded-[4px] transition-colors cursor-pointer whitespace-nowrap"
                                  >
                                    <Edit2 className="w-3.5 h-3.5" />Edit</button>
                                )}

                                {allowed.canCancel && (
                                  <button
                                    type="button"
                                    disabled={isSipBusy}
                                    onClick={() => onRequestCancel(sip)}
                                    className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium text-[#DC2626] dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10 disabled:opacity-40 disabled:cursor-not-allowed rounded-[4px] transition-colors cursor-pointer whitespace-nowrap"
                                    title="Cancel SIP permanently"
                                    aria-label={`Cancel SIP for ${sip.instrumentName}`}
                                  >
                                    <XCircle className="w-3.5 h-3.5" />
                                    <span>Cancel</span>
                                  </button>
                                )}
                              </div>

                              {allowed.canExecute && (
                                <Button
                                  size="sm"
                                  onClick={() => onExecuteSIP(sip)}
                                  disabled={isSipBusy}
                                  leftIcon={
                                    isExecuting ? (
                                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                                    ) : (
                                      <Play className="w-3.5 h-3.5 fill-current" />
                                    )
                                  }
                                  className="text-xs bg-amber-500 hover:bg-amber-400 text-black font-semibold"
                                >
                                  {isExecuting ? 'Executing...' : 'Execute Due'}
                                </Button>
                              )}
                            </>
                          )}
                        </div>
                      </Card>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {/* Tab 2: Due Installments List */}
          {activeTab === 'due' && (
            <>
              {dueSips.length === 0 ? (
                <EmptyState
                  icon={<CheckCircle2 className="w-6 h-6 text-emerald-500 dark:text-emerald-400" />}
                  title="All SIPs Up to Date"
                  description="There are no pending SIP installments due as of today."
                />
              ) : (
                <div className="space-y-3">
                  {dueSips.map((sip) => {
                    const isExecuting = isExecutingId === sip.id;
                    const isSipBusy =
                      isExecutingAll ||
                      isExecuting ||
                      updatingStatusId === sip.id ||
                      cancellingSipId === sip.id;
                    return (
                      <Card
                        key={sip.id}
                        variant="default"
                        padding="sm"
                        radius="2xl"
                        className="border-amber-300 dark:border-amber-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                      >
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <h4 className="font-bold text-slate-900 dark:text-white text-base">
                              {sip.instrumentName}
                            </h4>
                            <Badge variant="warning" size="sm">
                              Due for Execution
                            </Badge>
                          </div>
                          <p className="text-xs text-slate-600 dark:text-slate-400">
                            {sip.accountName} • {sip.frequency} Installment • Due:{' '}
                            <span className="text-amber-600 dark:text-amber-400 font-semibold">
                              {formatDate(sip.nextDueDate || sip.startDate)}
                            </span>
                          </p>
                          {sip.sourceAccountName && (
                            <p className="text-[11px] text-slate-500">
                              Auto-funding source: {sip.sourceAccountName}
                            </p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center justify-between sm:justify-end gap-3 sm:gap-4 shrink-0">
                          <div className="text-left sm:text-right">
                            <span className="text-xs text-slate-500 dark:text-slate-400 block">
                              Amount:
                            </span>
                            <span className="text-base font-bold text-slate-900 dark:text-white">
                              {formatCurrency(sip.amount)}
                            </span>
                          </div>

                          <Button
                            onClick={() => onExecuteSIP(sip)}
                            disabled={isSipBusy}
                            leftIcon={
                              isExecuting ? (
                                <RefreshCw className="w-4 h-4 animate-spin" />
                              ) : (
                                <Play className="w-4 h-4 fill-current" />
                              )
                            }
                            className="bg-amber-500 hover:bg-amber-400 text-black font-semibold"
                          >
                            {isExecuting ? 'Executing...' : 'Execute Installment'}
                          </Button>
                        </div>
                      </Card>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {/* Tab 3: Execution History Log */}
          {activeTab === 'history' && (
            <Card variant="default" padding="none" radius="2xl" className="overflow-hidden">
              {executions.length === 0 ? (
                <div className="p-4">
                  <EmptyState
                    icon={<History className="w-6 h-6 text-slate-400" />}
                    title="No Executions Yet"
                    description="Executed SIP transactions and failure logs will appear here."
                  />
                </div>
              ) : (
                <div className="overflow-x-auto">
                <table className="w-full min-w-[780px] text-left text-xs text-slate-700 dark:text-slate-300 border-collapse">
                  <thead className="border-b border-slate-200/80 dark:border-white/[0.08] text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 bg-[#F9FAFC] dark:bg-black/30">
                    <tr>
                      <th className="py-3.5 px-4">Execution Date</th>
                      <th className="py-3.5 px-4">Due Date</th>
                      <th className="py-3.5 px-4">Instrument / Fund</th>
                      <th className="py-3.5 px-4">Status</th>
                      <th className="py-3.5 px-4 text-right">Amount</th>
                      <th className="py-3.5 px-4 text-right">NAV / Price</th>
                      <th className="py-3.5 px-4 text-right">Units Allocated</th>
                      <th className="py-3.5 px-4">Notes / Failure Reason</th>
                    </tr>
                  </thead>
                  <tbody className="bg-white dark:bg-[#0F1118] divide-y divide-slate-100 dark:divide-white/[0.05]">
                    {executions.map((ex) => (
                      <tr
                        key={ex.id}
                        className="hover:bg-[#F9FAFC] dark:hover:bg-white/[0.03] transition-colors"
                      >
                        <td className="py-3.5 px-4 font-mono text-slate-800 dark:text-slate-200">
                          {formatDate(ex.executionDate)}
                        </td>
                        <td className="py-3.5 px-4 font-mono text-slate-500 dark:text-slate-400">
                          {formatDate(ex.dueDate)}
                        </td>
                        <td className="py-3.5 px-4 font-medium text-slate-900 dark:text-white">
                          {ex.instrumentName || 'SIP Instrument'}
                        </td>
                        <td className="py-3.5 px-4">
                          <Badge
                            variant={
                              ex.status === 'EXECUTED'
                                ? 'success'
                                : ex.status === 'INSUFFICIENT_FUNDS'
                                  ? 'warning'
                                  : 'danger'
                            }
                            size="sm"
                          >
                            {ex.status}
                          </Badge>
                        </td>
                        <td className="py-3.5 px-4 text-right font-semibold text-slate-900 dark:text-white font-mono">
                          {formatCurrency(ex.amount)}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono text-slate-700 dark:text-slate-300">
                          {parseFloat(ex.price) > 0 ? formatUnitPrice(ex.price) : '—'}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono text-emerald-600 dark:text-emerald-400 font-semibold">
                          {parseFloat(ex.quantity) > 0 ? ex.quantity : '0.00'}
                        </td>
                        <td className="py-3.5 px-4 text-slate-500 dark:text-slate-400 max-w-xs truncate">
                          {ex.failureReason ? (
                            <span className="text-rose-600 dark:text-rose-400">
                              {ex.failureReason}
                            </span>
                          ) : (
                            <span className="text-emerald-600 dark:text-emerald-400/80">
                              Order processed successfully
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
              )}
            </Card>
          )}
        </>
      )}

      {/* Terminal Cancel Confirmation Modal */}
      <ConfirmationModal
        isOpen={Boolean(sipToCancel)}
        onClose={onCloseCancelModal}
        onConfirm={onConfirmCancel}
        title="Cancel SIP Plan?"
        message={
          sipToCancel
            ? `Cancelling the SIP plan for "${sipToCancel.instrumentName || 'this instrument'}" is a permanent terminal action. Cancelled SIP plans cannot be reactivated or edited later, though past executed transactions remain preserved.`
            : 'Cancelling this SIP plan is a permanent terminal action and cannot be undone.'
        }
        actionType="DELETE"
        confirmLabel="Cancel SIP"
        cancelLabel="Keep Plan"
        isLoading={cancellingSipId !== null}
      />
    </div>
  );
};

export const SIPManagementView: React.FC<SIPManagementViewProps> = ({
  onNavigate,
}) => {
  const [state, dispatch] = useReducer(
    sipManagementReducer,
    undefined,
    createInitialSipManagementState
  );
  const [activeTab, setActiveTab] = useState<'sips' | 'due' | 'history'>('sips');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');

  // Action-locking states + synchronous refs to prevent duplicate/racing submissions
  const [isExecutingId, setIsExecutingId] = useState<string | null>(null);
  const [updatingStatusId, setUpdatingStatusId] = useState<string | null>(null);
  const [cancellingSipId, setCancellingSipId] = useState<string | null>(null);
  const [isExecutingAll, setIsExecutingAll] = useState(false);

  const busySipIdsRef = useRef<Set<string>>(new Set());
  const isExecutingAllRef = useRef(false);
  const requestIdRef = useRef(0);

  // Modals
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [sipToEdit, setSipToEdit] = useState<SIPPlan | null>(null);
  const [sipToCancel, setSipToCancel] = useState<SIPPlan | null>(null);

  const { success, error } = useToast();

  const loadData = useCallback(
    async (options?: { background?: boolean }) => {
      const requestId = ++requestIdRef.current;
      dispatch({ type: 'FETCH_START', requestId, background: options?.background });
      try {
        const [allSips, due, execs] = await Promise.all([
          api.investments.getSIPs({ includeInactive: true }),
          api.investments.getDueSIPs(),
          api.investments.getSIPExecutions({ limit: 50 }),
        ]);

        const execItems = execs?.items || (Array.isArray(execs) ? execs : []);
        const execTotal = typeof execs?.total === 'number' ? execs.total : execItems.length;

        dispatch({
          type: 'FETCH_SUCCESS',
          requestId,
          sips: allSips || [],
          dueSips: due || [],
          executions: execItems,
          executionsTotal: execTotal,
        });
      } catch (err: any) {
        const msg = err?.message || 'Failed to load SIP information';
        dispatch({ type: 'FETCH_ERROR', requestId, error: msg });
        if (requestId === requestIdRef.current) {
          error(msg);
        }
      }
    },
    [error]
  );

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleExecuteSIP = async (sip: SIPPlan) => {
    if (isExecutingAllRef.current || busySipIdsRef.current.has(sip.id)) {
      return;
    }

    busySipIdsRef.current.add(sip.id);
    setIsExecutingId(sip.id);
    try {
      const res = await api.investments.executeSIP(sip.id);
      success(res.message || 'SIP executed successfully!');
    } catch (err: any) {
      error(err?.message || 'SIP execution failed');
    } finally {
      // Always refresh plans, due counts, and execution history (including recorded failure rows)
      await loadData({ background: true });
      busySipIdsRef.current.delete(sip.id);
      setIsExecutingId(null);
    }
  };

  const handleExecuteAllDue = async () => {
    if (
      state.dueSips.length === 0 ||
      isExecutingAllRef.current ||
      busySipIdsRef.current.size > 0
    ) {
      return;
    }

    isExecutingAllRef.current = true;
    setIsExecutingAll(true);

    let successCount = 0;
    const failures: ExecuteAllFailureDetail[] = [];

    for (const sip of state.dueSips) {
      try {
        await api.investments.executeSIP(sip.id);
        successCount++;
      } catch (err: any) {
        failures.push({
          sipId: sip.id,
          label: sip.instrumentName || sip.symbol || 'SIP Plan',
          reason: err?.message || 'Execution failed',
        });
      }
    }

    const summary = formatExecuteAllSummary(successCount, failures);
    if (summary.successMessage) {
      success(summary.successMessage);
    }
    if (summary.failureMessage) {
      error(summary.failureMessage);
    }

    await loadData({ background: true });
    isExecutingAllRef.current = false;
    setIsExecutingAll(false);
  };

  const handleToggleStatus = async (sip: SIPPlan, newStatus: 'ACTIVE' | 'PAUSED') => {
    if (isExecutingAllRef.current || busySipIdsRef.current.has(sip.id)) {
      return;
    }

    busySipIdsRef.current.add(sip.id);
    setUpdatingStatusId(sip.id);
    try {
      await api.investments.setSIPStatus(sip.id, newStatus);
      success(`SIP plan ${newStatus.toLowerCase()} successfully`);
      await loadData({ background: true });
    } catch (err: any) {
      error(err?.message || 'Failed to update SIP status');
    } finally {
      busySipIdsRef.current.delete(sip.id);
      setUpdatingStatusId(null);
    }
  };

  const handleConfirmCancel = async () => {
    if (
      !sipToCancel ||
      isExecutingAllRef.current ||
      busySipIdsRef.current.has(sipToCancel.id)
    ) {
      return;
    }

    const targetSip = sipToCancel;
    busySipIdsRef.current.add(targetSip.id);
    setCancellingSipId(targetSip.id);
    try {
      await api.investments.setSIPStatus(targetSip.id, 'CANCELLED');
      success('SIP plan cancelled permanently.');
      setSipToCancel(null);
      await loadData({ background: true });
    } catch (err: any) {
      error(err?.message || 'Failed to cancel SIP plan');
    } finally {
      busySipIdsRef.current.delete(targetSip.id);
      setCancellingSipId(null);
    }
  };

  return (
    <>
      <SIPManagementContent
        state={state}
        activeTab={activeTab}
        statusFilter={statusFilter}
        isExecutingId={isExecutingId}
        updatingStatusId={updatingStatusId}
        cancellingSipId={cancellingSipId}
        isExecutingAll={isExecutingAll}
        sipToCancel={sipToCancel}
        onNavigate={onNavigate}
        onRefresh={() => loadData({ background: true })}
        onRetry={() => loadData()}
        onOpenCreateModal={() => {
          setSipToEdit(null);
          setIsModalOpen(true);
        }}
        onOpenEditModal={(sip) => {
          if (sip.status === 'COMPLETED' || sip.status === 'CANCELLED') return;
          setSipToEdit(sip);
          setIsModalOpen(true);
        }}
        onChangeTab={setActiveTab}
        onChangeStatusFilter={setStatusFilter}
        onToggleStatus={handleToggleStatus}
        onRequestCancel={(sip) => {
          if (
            isExecutingAllRef.current ||
            busySipIdsRef.current.has(sip.id) ||
            sip.status === 'COMPLETED' ||
            sip.status === 'CANCELLED'
          ) {
            return;
          }
          setSipToCancel(sip);
        }}
        onCloseCancelModal={() => {
          if (cancellingSipId === null) {
            setSipToCancel(null);
          }
        }}
        onConfirmCancel={handleConfirmCancel}
        onExecuteSIP={handleExecuteSIP}
        onExecuteAllDue={handleExecuteAllDue}
      />

      {/* Create / Edit SIP Modal */}
      {isModalOpen && (
        <SIPModal
          isOpen={isModalOpen}
          onClose={() => {
            setIsModalOpen(false);
            setSipToEdit(null);
          }}
          onSuccess={() => loadData({ background: true })}
          sipToEdit={sipToEdit}
        />
      )}
    </>
  );
};

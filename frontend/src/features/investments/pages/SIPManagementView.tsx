import React, { useState, useEffect } from 'react';
import {
  SIPPlan,
  SIPExecution,
} from '../../../types/index.ts';
import { Button } from '../../../components/common/Button.tsx';
import { Badge } from '../../../components/common/Badge.tsx';
import { Card } from '../../../components/common/Card.tsx';
import { EmptyState } from '../../../components/common/EmptyState.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { api } from '../../../services/api.ts';
import { formatCurrency, formatDate } from '../../../utils/formatters.ts';
import { SIPModal } from '../components/SIPModal.tsx';
import {
  Calendar,
  Play,
  Pause,
  Plus,
  RefreshCw,
  Clock,
  CheckCircle2,
  AlertTriangle,
  TrendingUp,
  History,
} from 'lucide-react';

interface SIPManagementViewProps {
  onNavigate?: (view: any) => void;
  onOpenTradeModal?: () => void;
}

export const SIPManagementView: React.FC<SIPManagementViewProps> = ({
  onNavigate,
  onOpenTradeModal,
}) => {
  const [sips, setSips] = useState<SIPPlan[]>([]);
  const [dueSips, setDueSips] = useState<SIPPlan[]>([]);
  const [executions, setExecutions] = useState<SIPExecution[]>([]);
  const [activeTab, setActiveTab] = useState<'sips' | 'due' | 'history'>('sips');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');

  const [isLoading, setIsLoading] = useState(true);
  const [isExecutingId, setIsExecutingId] = useState<string | null>(null);
  const [isExecutingAll, setIsExecutingAll] = useState(false);

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [sipToEdit, setSipToEdit] = useState<SIPPlan | null>(null);

  const { success, error, info } = useToast();

  const loadData = async () => {
    setIsLoading(true);
    try {
      const [allSips, due, execs] = await Promise.all([
        api.investments.getSIPs({ includeInactive: true }),
        api.investments.getDueSIPs(),
        api.investments.getSIPExecutions({ limit: 50 }),
      ]);
      setSips(allSips || []);
      setDueSips(due || []);
      setExecutions(execs?.items || (Array.isArray(execs) ? execs : []));
    } catch (err: any) {
      error(err.message || 'Failed to load SIP information');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleExecuteSIP = async (sip: SIPPlan) => {
    setIsExecutingId(sip.id);
    try {
      const res = await api.investments.executeSIP(sip.id);
      if (res.success) {
        success(res.message || 'SIP executed successfully!');
        await loadData();
      } else {
        if (res.status === 'PRICE_UNAVAILABLE') {
          error(`Market Price/NAV unavailable for ${sip.instrumentName}. Please refresh market prices.`);
        } else if (res.status === 'INSUFFICIENT_FUNDS') {
          error(`Insufficient funds in source account for ${sip.instrumentName}.`);
        } else {
          error(res.message || 'SIP execution failed');
        }
      }
    } catch (err: any) {
      error(err.message || 'Execution error');
    } finally {
      setIsExecutingId(null);
    }
  };

  const handleExecuteAllDue = async () => {
    if (dueSips.length === 0) return;
    setIsExecutingAll(true);
    let successCount = 0;
    let failCount = 0;

    for (const sip of dueSips) {
      try {
        const res = await api.investments.executeSIP(sip.id);
        if (res.success) {
          successCount++;
        } else {
          failCount++;
        }
      } catch (e) {
        failCount++;
      }
    }

    if (successCount > 0) {
      success(`Successfully executed ${successCount} SIP installment${successCount > 1 ? 's' : ''}`);
    }
    if (failCount > 0) {
      error(`${failCount} SIP execution(s) failed or require attention`);
    }

    await loadData();
    setIsExecutingAll(false);
  };

  const handleToggleStatus = async (sip: SIPPlan, newStatus: 'ACTIVE' | 'PAUSED' | 'CANCELLED') => {
    try {
      await api.investments.setSIPStatus(sip.id, newStatus);
      success(`SIP plan ${newStatus.toLowerCase()} successfully`);
      await loadData();
    } catch (err: any) {
      error(err.message || 'Failed to update SIP status');
    }
  };

  // Filtered SIP list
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

  return (
    <div className="space-y-6">
      {/* Top Header & Metrics Banner */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2.5">
            <Calendar className="w-6 h-6 text-violet-600 dark:text-violet-400" />
            SIP Management & Schedules
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Systematic investment plans, automated recurring orders, and due installment executions
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {onNavigate && (
            <Button
              id="btn-goto-portfolio"
              data-testid="btn-goto-portfolio"
              onClick={() => onNavigate('portfolio')}
              variant="outline"
              size="sm"
              leftIcon={<TrendingUp className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />}
              className="border-slate-200 dark:border-white/[0.08] hover:bg-slate-100 dark:hover:bg-white/[0.05]"
            >
              Portfolio
            </Button>
          )}

          <Button
            onClick={loadData}
            variant="outline"
            size="sm"
            disabled={isLoading}
            leftIcon={<RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />}
            className="border-slate-200 dark:border-white/[0.08] hover:bg-slate-100 dark:hover:bg-white/[0.05]"
          >
            Refresh
          </Button>

          <Button
            onClick={() => {
              setSipToEdit(null);
              setIsModalOpen(true);
            }}
            size="sm"
            leftIcon={<Plus className="w-4 h-4" />}
            className="bg-violet-600 hover:bg-violet-500 text-white shadow-lg shadow-violet-600/20"
          >
            New SIP Plan
          </Button>
        </div>
      </div>

      {/* KPI Stats Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card variant="default" padding="sm" radius="2xl" className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-violet-500/10 border border-violet-500/20 flex items-center justify-center shrink-0">
            <Play className="w-5 h-5 text-violet-600 dark:text-violet-400" />
          </div>
          <div>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Active SIP Plans</p>
            <h3 className="text-xl font-bold text-slate-900 dark:text-white mt-0.5">{activeSips.length}</h3>
            <p className="text-[11px] text-slate-500 mt-0.5">{sips.length} total registered</p>
          </div>
        </Card>

        <Card variant="default" padding="sm" radius="2xl" className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center shrink-0">
            <TrendingUp className="w-5 h-5 text-cyan-600 dark:text-cyan-400" />
          </div>
          <div>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Monthly Commitment</p>
            <h3 className="text-xl font-bold text-slate-900 dark:text-white mt-0.5">{formatCurrency(monthlyTotal)}</h3>
            <p className="text-[11px] text-cyan-600 dark:text-cyan-400/80 mt-0.5">Recurring investment</p>
          </div>
        </Card>

        <Card variant="default" padding="sm" radius="2xl" className="flex items-center gap-4">
          <div
            className={`w-12 h-12 rounded-xl flex items-center justify-center shrink-0 ${
              dueSips.length > 0
                ? 'bg-amber-500/10 border border-amber-500/20 text-amber-600 dark:text-amber-400'
                : 'bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400'
            }`}
          >
            <Clock className="w-5 h-5" />
          </div>
          <div>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Due for Execution</p>
            <h3 className="text-xl font-bold text-slate-900 dark:text-white mt-0.5">{dueSips.length}</h3>
            <p
              className={`text-[11px] mt-0.5 font-medium ${
                dueSips.length > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'
              }`}
            >
              {dueSips.length > 0 ? 'Ready to execute' : 'All schedules up to date'}
            </p>
          </div>
        </Card>

        <Card variant="default" padding="sm" radius="2xl" className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center shrink-0">
            <History className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
          </div>
          <div>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Executed Transactions</p>
            <h3 className="text-xl font-bold text-slate-900 dark:text-white mt-0.5">{executions.length}</h3>
            <p className="text-[11px] text-slate-500 mt-0.5">Historical orders</p>
          </div>
        </Card>
      </div>

      {/* Due SIPs Alert Banner */}
      {dueSips.length > 0 && (
        <div className="p-4 sm:p-5 rounded-2xl bg-amber-50 dark:bg-[#0F1118] dark:bg-gradient-to-r dark:from-amber-500/15 dark:via-orange-500/10 dark:to-transparent border border-amber-300 dark:border-amber-500/30 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-md shadow-amber-500/5">
          <div className="flex items-start gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-500/30 flex items-center justify-center text-amber-600 dark:text-amber-400 shrink-0 mt-0.5 sm:mt-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                {dueSips.length} SIP Installment{dueSips.length > 1 ? 's' : ''} Due for Execution
                <Badge variant="warning" size="sm">
                  Action Required
                </Badge>
              </h4>
              <p className="text-xs text-amber-900 dark:text-slate-300 mt-0.5">
                Installment schedules have matured for today. Click below to execute orders and allocate
                holding units.
              </p>
            </div>
          </div>

          <Button
            onClick={handleExecuteAllDue}
            disabled={isExecutingAll}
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
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('sips')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
              activeTab === 'sips'
                ? 'bg-violet-50 text-violet-700 border border-violet-200 dark:bg-violet-600/20 dark:text-violet-300 dark:border-violet-500/30'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/[0.04]'
            }`}
          >
            SIP Plans ({sips.length})
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('due')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1.5 ${
              activeTab === 'due'
                ? 'bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-500/20 dark:text-amber-300 dark:border-amber-500/30'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/[0.04]'
            }`}
          >
            Due Installments
            {dueSips.length > 0 && (
              <span className="w-4 h-4 rounded-full bg-amber-500 text-black text-[10px] font-bold flex items-center justify-center">
                {dueSips.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
              activeTab === 'history'
                ? 'bg-violet-50 text-violet-700 border border-violet-200 dark:bg-violet-600/20 dark:text-violet-300 dark:border-violet-500/30'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/[0.04]'
            }`}
          >
            Execution History ({executions.length})
          </button>
        </div>

        {activeTab === 'sips' && (
          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-500 dark:text-slate-400">Filter:</span>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-2.5 py-1 rounded-lg bg-slate-50 dark:bg-[#121622] border border-slate-200 dark:border-white/[0.08] text-xs text-slate-800 dark:text-white focus:outline-none"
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
                  onClick={() => {
                    setSipToEdit(null);
                    setIsModalOpen(true);
                  }}
                  leftIcon={<Plus className="w-4 h-4" />}
                  className="bg-violet-600 hover:bg-violet-500"
                >
                  Create First SIP Plan
                </Button>
              }
            />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredSips.map((sip) => {
                const isDue = dueSips.some((d) => d.id === sip.id);
                const isExecuting = isExecutingId === sip.id;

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
                          <h3 className="font-semibold text-slate-900 dark:text-white text-base leading-tight">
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

                        <Badge
                          variant={
                            sip.status === 'ACTIVE'
                              ? isDue
                                ? 'warning'
                                : 'success'
                              : sip.status === 'PAUSED'
                              ? 'secondary'
                              : 'danger'
                          }
                          size="sm"
                        >
                          {isDue ? 'DUE NOW' : sip.status}
                        </Badge>
                      </div>

                      {/* Amount & Account */}
                      <Card variant="subtle" padding="none" radius="xl" className="p-3 space-y-2 mb-4">
                        <div className="flex items-center justify-between">
                          <span className="text-xs text-slate-500 dark:text-slate-400">Installment Amount:</span>
                          <span className="text-sm font-bold text-slate-900 dark:text-white">
                            {formatCurrency(sip.amount)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-xs text-slate-500 dark:text-slate-400">Frequency:</span>
                          <span className="text-xs font-semibold text-violet-600 dark:text-violet-300">
                            {sip.frequency}
                            {sip.dayOfMonth ? ` (Day ${sip.dayOfMonth})` : ''}
                          </span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-xs text-slate-500 dark:text-slate-400">Demat / Platform:</span>
                          <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                            {sip.accountName}
                          </span>
                        </div>
                        {sip.sourceAccountName && (
                          <div className="flex items-center justify-between">
                            <span className="text-xs text-slate-500 dark:text-slate-400">Source Bank:</span>
                            <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                              {sip.sourceAccountName}
                            </span>
                          </div>
                        )}
                      </Card>

                      {/* Schedule Timeline */}
                      <div className="space-y-1 text-xs text-slate-500 dark:text-slate-400 mb-4">
                        <div className="flex items-center justify-between">
                          <span>Next Due Date:</span>
                          <span
                            className={`font-semibold ${
                              isDue ? 'text-amber-600 dark:text-amber-400' : 'text-slate-800 dark:text-slate-200'
                            }`}
                          >
                            {sip.nextDueDate ? formatDate(sip.nextDueDate) : 'N/A'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-[11px]">
                          <span>Started:</span>
                          <span>{formatDate(sip.startDate)}</span>
                        </div>
                        {sip.endDate && (
                          <div className="flex items-center justify-between text-[11px]">
                            <span>Ends:</span>
                            <span>{formatDate(sip.endDate)}</span>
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
                    <div className="pt-3 border-t border-slate-200/90 dark:border-white/[0.08] flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        {sip.status === 'ACTIVE' ? (
                          <button
                            type="button"
                            onClick={() => handleToggleStatus(sip, 'PAUSED')}
                            className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-slate-500 dark:text-slate-400 hover:text-amber-600 dark:hover:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-500/10 transition-colors cursor-pointer"
                            title="Pause SIP"
                            aria-label={`Pause SIP for ${sip.instrumentName}`}
                          >
                            <Pause className="w-4 h-4" />
                          </button>
                        ) : sip.status === 'PAUSED' ? (
                          <button
                            type="button"
                            onClick={() => handleToggleStatus(sip, 'ACTIVE')}
                            className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-slate-500 dark:text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-500/10 transition-colors cursor-pointer"
                            title="Resume SIP"
                            aria-label={`Resume SIP for ${sip.instrumentName}`}
                          >
                            <Play className="w-4 h-4" />
                          </button>
                        ) : null}

                        <button
                          type="button"
                          onClick={() => {
                            setSipToEdit(sip);
                            setIsModalOpen(true);
                          }}
                          className="inline-flex items-center justify-center px-2.5 py-1 text-xs text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/[0.06] rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                        >
                          Edit
                        </button>
                      </div>

                      {sip.status === 'ACTIVE' && (
                        <Button
                          size="sm"
                          onClick={() => handleExecuteSIP(sip)}
                          disabled={isExecuting}
                          leftIcon={
                            isExecuting ? (
                              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Play className="w-3.5 h-3.5 fill-current" />
                            )
                          }
                          className={`text-xs ${
                            isDue
                              ? 'bg-amber-500 hover:bg-amber-400 text-black font-semibold'
                              : 'bg-violet-600 hover:bg-violet-500 text-white'
                          }`}
                        >
                          {isExecuting ? 'Executing...' : isDue ? 'Execute Due' : 'Execute Now'}
                        </Button>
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
                        <h4 className="font-bold text-slate-900 dark:text-white text-base">{sip.instrumentName}</h4>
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

                    <div className="flex items-center gap-4 shrink-0">
                      <div className="text-right">
                        <span className="text-xs text-slate-500 dark:text-slate-400 block">Amount:</span>
                        <span className="text-base font-bold text-slate-900 dark:text-white">
                          {formatCurrency(sip.amount)}
                        </span>
                      </div>

                      <Button
                        onClick={() => handleExecuteSIP(sip)}
                        disabled={isExecuting}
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
        <Card variant="default" padding="sm" radius="2xl" className="overflow-x-auto">
          {executions.length === 0 ? (
            <EmptyState
              icon={<History className="w-6 h-6 text-slate-400" />}
              title="No Executions Yet"
              description="Executed SIP transactions and failure logs will appear here."
            />
          ) : (
            <table className="w-full text-left text-xs text-slate-700 dark:text-slate-300">
              <thead className="border-b border-slate-200 dark:border-white/[0.08] text-[11px] uppercase tracking-wider text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-white/[0.02]">
                <tr>
                  <th className="py-3 px-4">Execution Date</th>
                  <th className="py-3 px-4">Due Date</th>
                  <th className="py-3 px-4">Instrument / Fund</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Amount</th>
                  <th className="py-3 px-4 text-right">NAV / Price</th>
                  <th className="py-3 px-4 text-right">Units Allocated</th>
                  <th className="py-3 px-4">Notes / Failure Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-white/[0.04]">
                {executions.map((ex) => (
                  <tr key={ex.id} className="hover:bg-slate-50 dark:hover:bg-white/[0.02] transition-colors">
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
                      {parseFloat(ex.price) > 0 ? `₹${ex.price}` : '—'}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono text-emerald-600 dark:text-emerald-400 font-semibold">
                      {parseFloat(ex.quantity) > 0 ? ex.quantity : '0.00'}
                    </td>
                    <td className="py-3.5 px-4 text-slate-500 dark:text-slate-400 max-w-xs truncate">
                      {ex.failureReason ? (
                        <span className="text-rose-600 dark:text-rose-400">{ex.failureReason}</span>
                      ) : (
                        <span className="text-emerald-600 dark:text-emerald-400/80">Order processed successfully</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}
      {/* Modal */}
      {isModalOpen && (
        <SIPModal
          isOpen={isModalOpen}
          onClose={() => {
            setIsModalOpen(false);
            setSipToEdit(null);
          }}
          onSuccess={loadData}
          sipToEdit={sipToEdit}
        />
      )}
    </div>
  );
};

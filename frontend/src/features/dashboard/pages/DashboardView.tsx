import React, { useState, useEffect } from 'react';
import { useAuth } from '../../../context/AuthContext.tsx';
import { api } from '../../../services/api.ts';
import { DashboardSummary } from '../../../types/index.ts';
import { formatCurrency, formatDate } from '../../../utils/formatters.ts';
import { Button } from '../../../components/common/Button.tsx';
import { Badge } from '../../../components/common/Badge.tsx';
import { Card } from '../../../components/common/Card.tsx';
import { NetWorthChart } from '../components/charts/NetWorthChart.tsx';
import { CashflowTrendChart } from '../components/charts/CashflowTrendChart.tsx';
import { ExpenseAllocationChart } from '../components/charts/ExpenseAllocationChart.tsx';
import { NetWorthBackgroundDecoration } from '../components/NetWorthBackgroundDecoration.tsx';
import { Tooltip } from '../../../components/common/Tooltip.tsx';
import {
  TrendingUp,
  TrendingDown,
  Building2,
  FileSpreadsheet,
  ArrowUpRight,
  ArrowDownLeft,
  ArrowLeftRight,
  Landmark,
} from 'lucide-react';

interface DashboardViewProps {
  onNavigate: (view: any) => void;
  onOpenTransactionModal: (defaultType?: 'INCOME' | 'EXPENSE' | 'TRANSFER') => void;
  onOpenAccountModal: () => void;
  onOpenAssetModal: () => void;
  onOpenLiabilityModal: () => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  onNavigate,
  onOpenTransactionModal,
  onOpenAccountModal,
  onOpenAssetModal,
  onOpenLiabilityModal,
}) => {
  const { user } = useAuth();
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const currency = user?.currency || 'INR';

  const loadSummary = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const data = await api.dashboard.getSummary();
      setSummary(data);
    } catch (err: any) {
      console.error('Error fetching dashboard summary:', err);
      setError(err.message || 'Failed to load financial overview');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadSummary();
  }, [user]);

  if (isLoading) {
    return (
      <div className="space-y-6">
        <Card variant="skeleton" padding="none" radius="3xl" className="h-44" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Card key={i} variant="skeleton" padding="none" radius="2xl" className="h-28" />
          ))}
        </div>
        <Card variant="skeleton" padding="none" radius="3xl" className="h-64" />
      </div>
    );
  }

  if (error || !summary) {
    return (
      <Card variant="error" padding="lg" radius="3xl" className="p-8 text-center max-w-xl mx-auto my-8">
        <p className="text-rose-700 dark:text-rose-300 font-medium mb-3">{error || 'Could not load summary'}</p>
        <Button onClick={loadSummary} size="sm" variant="outline">
          Retry Loading
        </Button>
      </Card>
    );
  }

  const netWorthNum = parseFloat(summary.netWorth);
  const isNetWorthPositive = netWorthNum >= 0;

  // Time-aware dynamic user greeting
  const getGreetingTime = () => {
    const hour = new Date().getHours();
    if (hour >= 5 && hour < 12) return 'Good morning';
    if (hour >= 12 && hour < 17) return 'Good afternoon';
    return 'Good evening';
  };

  const firstName = user?.name?.trim() ? user.name.trim().split(/\s+/)[0] : '';
  const greetingTime = getGreetingTime();

  return (
    <div className="space-y-6 sm:space-y-8 text-left pb-12">
      {/* Dynamic User Welcome Area */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2">
            <span>{greetingTime}{firstName ? `, ${firstName}` : ''}</span>
            <span className="inline-block hover:rotate-12 transition-transform duration-200 select-none cursor-default" aria-hidden="true">
              👋
            </span>
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Here's your financial snapshot for today.
          </p>
        </div>
      </div>

      {/* Primary Net Worth Hero Banner */}
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-white via-white to-slate-50 dark:from-[#0F1118] dark:via-[#121522] dark:to-[#0A0C14] border border-slate-200/90 dark:border-white/[0.09] p-6 sm:p-8 shadow-md shadow-slate-900/5 dark:shadow-2xl">
        {/* Subtle finance animated background decoration with reduced motion support */}
        <NetWorthBackgroundDecoration />

        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div>
            <div className="flex items-center gap-2 mb-1.5">
              <span className="text-xs font-semibold uppercase tracking-widest text-slate-500 dark:text-slate-400">
                Dynamic Net Worth
              </span>
              <Badge variant="violet" size="sm" title="Synchronized with latest market closing prices & mutual fund NAVs">
                Daily Sync
              </Badge>
            </div>
            <div className="flex items-baseline gap-3">
              <h2
                className={`text-3xl sm:text-4xl md:text-5xl font-black tracking-tight font-mono ${
                  isNetWorthPositive ? 'text-slate-900 dark:text-white' : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {formatCurrency(summary.netWorth, currency)}
              </h2>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-2 flex flex-wrap items-center gap-2">
              <span className="text-slate-600 dark:text-slate-300">Gross Assets: <strong className="font-semibold text-emerald-600 dark:text-emerald-400 font-mono">{formatCurrency(summary.totalAssets, currency)}</strong></span>
              <span>•</span>
              <span className="text-slate-600 dark:text-slate-300">Effective Liabilities: <strong className="font-semibold text-rose-600 dark:text-rose-400 font-mono">{formatCurrency(summary.totalLiabilities, currency)}</strong></span>
            </p>
          </div>

          {/* Quick Action Buttons */}
          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              onClick={() => onOpenTransactionModal('INCOME')}
              size="sm"
              variant="glass"
              leftIcon={<ArrowDownLeft className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />}
              className="border-emerald-500/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10 min-h-[44px] sm:min-h-[38px]"
            >
              + Income
            </Button>
            <Button
              onClick={() => onOpenTransactionModal('EXPENSE')}
              size="sm"
              variant="glass"
              leftIcon={<ArrowUpRight className="w-4 h-4 text-rose-600 dark:text-rose-400" />}
              className="border-rose-500/30 text-rose-700 dark:text-rose-300 hover:bg-rose-500/10 min-h-[44px] sm:min-h-[38px]"
            >
              + Expense
            </Button>
            <Button
              onClick={() => onOpenTransactionModal('TRANSFER')}
              size="sm"
              variant="glass"
              leftIcon={<ArrowLeftRight className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />}
              className="border-cyan-500/30 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-500/10 min-h-[44px] sm:min-h-[38px]"
            >
              Transfer
            </Button>
          </div>
        </div>
      </div>

      {/* 4-Stat Core Metrics Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Total Assets Card */}
        <Card
          variant="interactive"
          padding="md"
          radius="2xl"
          onClick={() => onNavigate('assets')}
          className="hover:border-emerald-500/40 dark:hover:border-emerald-500/35 cursor-pointer group"
        >
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 mb-3">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-semibold uppercase tracking-wider">Total Assets</span>
              <Tooltip
                content="Total combined balance of liquid bank accounts, investments, physical assets, and gold."
                label="Total Assets explanation"
              />
            </div>
            <div className="w-8 h-8 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-600 dark:text-emerald-400 group-hover:scale-105 transition-transform">
              <Building2 className="w-4 h-4" />
            </div>
          </div>
          <p className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white font-mono tracking-tight">
            {formatCurrency(summary.totalAssets, currency)}
          </p>
          <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
            <span>Accounts: {formatCurrency(summary.totalAccountBalance, currency)}</span>
            <span>{summary.assetsCount} items</span>
          </div>
        </Card>

        {/* Total Liabilities Card */}
        <Card
          variant="interactive"
          padding="md"
          radius="2xl"
          onClick={() => onNavigate('liabilities')}
          className="hover:border-rose-500/40 dark:hover:border-rose-500/35 cursor-pointer group"
        >
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 mb-3">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-semibold uppercase tracking-wider">Total Liabilities</span>
              <Tooltip
                content="Sum of all active personal loans, home mortgages, vehicle loans, and credit balances."
                label="Total Liabilities explanation"
              />
            </div>
            <div className="w-8 h-8 rounded-xl bg-rose-500/10 border border-rose-500/20 flex items-center justify-center text-rose-600 dark:text-rose-400 group-hover:scale-105 transition-transform">
              <FileSpreadsheet className="w-4 h-4" />
            </div>
          </div>
          <p className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white font-mono tracking-tight">
            {formatCurrency(summary.totalLiabilities, currency)}
          </p>
          <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
            <span>Active Loans: {summary.liabilitiesCount}</span>
            <span className="text-rose-600 dark:text-rose-400 font-medium">Payable</span>
          </div>
        </Card>

        {/* Monthly Income Card */}
        <Card
          variant="interactive"
          padding="md"
          radius="2xl"
          onClick={() => onNavigate('transactions')}
          className="hover:border-violet-500/40 dark:hover:border-violet-500/35 cursor-pointer group"
        >
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 mb-3">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-semibold uppercase tracking-wider">Monthly Income</span>
              <Tooltip
                content="Total positive cash inflows recorded during the current calendar month."
                label="Monthly Income explanation"
              />
            </div>
            <div className="w-8 h-8 rounded-xl bg-violet-500/10 border border-violet-500/20 flex items-center justify-center text-violet-600 dark:text-violet-400 group-hover:scale-105 transition-transform">
              <TrendingUp className="w-4 h-4" />
            </div>
          </div>
          <p className="text-xl sm:text-2xl font-bold text-emerald-600 dark:text-emerald-400 font-mono tracking-tight">
            +{formatCurrency(summary.monthlyIncome, currency)}
          </p>
          <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
            <span>Current Month</span>
            <span className="text-emerald-600 dark:text-emerald-400 font-medium">Inflow</span>
          </div>
        </Card>

        {/* Monthly Expenses & Savings Card */}
        <Card
          variant="interactive"
          padding="md"
          radius="2xl"
          onClick={() => onNavigate('transactions')}
          className="hover:border-cyan-500/40 dark:hover:border-cyan-500/35 cursor-pointer group"
        >
          <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 mb-3">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-semibold uppercase tracking-wider">Monthly Expenses</span>
              <Tooltip
                content="Total money outflows and expenses recorded during the current calendar month."
                label="Monthly Expenses explanation"
                align="right"
              />
            </div>
            <div className="w-8 h-8 rounded-xl bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center text-cyan-600 dark:text-cyan-400 group-hover:scale-105 transition-transform">
              <TrendingDown className="w-4 h-4" />
            </div>
          </div>
          <p className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-slate-100 font-mono tracking-tight">
            -{formatCurrency(summary.monthlyExpenses, currency)}
          </p>
          <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
            <span>Net Savings: {formatCurrency(summary.monthlySavings, currency)}</span>
            <span className="font-semibold text-emerald-600 dark:text-emerald-400">{summary.savingsRate}% rate</span>
          </div>
        </Card>
      </div>

      {/* Financial Analytics & Velocity Charts */}
      <div className="space-y-6">
        <NetWorthChart currency={currency} />

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <CashflowTrendChart currency={currency} />
          <ExpenseAllocationChart currency={currency} />
        </div>
      </div>

      {/* Two Column Layout: Recent Transactions & Portfolio Structure */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left 2 Cols: Recent Transactions */}
        <Card variant="default" padding="none" radius="3xl" className="lg:col-span-2 p-5 sm:p-6">
          <div className="flex items-center justify-between mb-5">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white tracking-tight">Recent Activity</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">Latest recorded income, expenses, and transfers</p>
            </div>
            <Button onClick={() => onNavigate('transactions')} size="sm" variant="ghost" className="text-xs min-h-[36px]">
              View All
            </Button>
          </div>

          {summary.recentTransactions.length === 0 ? (
            <div className="p-8 text-center border border-dashed border-slate-200 dark:border-white/[0.08] rounded-2xl">
              <p className="text-xs text-slate-500 dark:text-slate-400 mb-3">No transactions recorded yet.</p>
              <Button onClick={() => onOpenTransactionModal('INCOME')} size="sm">
                Add First Transaction
              </Button>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-white/[0.05]">
              {summary.recentTransactions.map((tx) => {
                const isIncome = tx.type === 'INCOME';
                const isTransfer = tx.type === 'TRANSFER';

                return (
                  <div
                    key={tx.id}
                    className="py-3.5 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-white/[0.03] px-2 rounded-xl transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
                          isIncome
                            ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'
                            : isTransfer
                            ? 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 border-cyan-500/20'
                            : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20'
                        }`}
                      >
                        {isIncome ? (
                          <ArrowDownLeft className="w-4 h-4" />
                        ) : isTransfer ? (
                          <ArrowLeftRight className="w-4 h-4" />
                        ) : (
                          <ArrowUpRight className="w-4 h-4" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-slate-900 dark:text-slate-200 truncate">{tx.description}</p>
                        <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                          <span>{formatDate(tx.transactionDate)}</span>
                          <span>•</span>
                          <span className="truncate">
                            {tx.accountName || 'Account'}
                            {isTransfer && tx.destinationAccountName && ` → ${tx.destinationAccountName}`}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <p
                        className={`text-sm font-bold font-mono ${
                          isIncome
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : isTransfer
                            ? 'text-cyan-600 dark:text-cyan-400'
                            : 'text-slate-900 dark:text-slate-100'
                        }`}
                      >
                        {isIncome ? '+' : isTransfer ? '⇄ ' : '-'}
                        {formatCurrency(tx.amount, currency)}
                      </p>
                      {tx.categoryName && (
                        <span
                          className="inline-block text-[10px] px-2 py-0.5 rounded-md font-medium mt-0.5"
                          style={{
                            backgroundColor: `${tx.categoryColor || '#8B5CF6'}15`,
                            color: tx.categoryColor || '#A78BFA',
                          }}
                        >
                          {tx.categoryName}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>

        {/* Right 1 Col: Quick Asset & Account Distribution */}
        <div className="space-y-6">
          {/* Accounts Breakdown Card */}
          <Card variant="default" padding="none" radius="3xl" className="p-5 sm:p-6">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <Landmark className="w-4 h-4 text-violet-600 dark:text-violet-400" />
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white tracking-tight">Liquid Reserves</h3>
              </div>
              <Button onClick={onOpenAccountModal} size="sm" variant="ghost" className="text-xs p-1 min-h-[36px]">
                + Add
              </Button>
            </div>

            <Card variant="subtle" padding="sm" radius="2xl" className="mb-3">
              <span className="text-[11px] text-slate-500 dark:text-slate-400 uppercase tracking-wider block mb-1">
                Bank & Cash Balances
              </span>
              <p className="text-xl font-bold text-slate-900 dark:text-white font-mono">
                {formatCurrency(summary.totalAccountBalance, currency)}
              </p>
              <p className="text-[11px] text-emerald-600 dark:text-emerald-400 mt-1">
                {summary.accountsCount} active financial accounts
              </p>
            </Card>

            <Button
              onClick={() => onNavigate('accounts')}
              size="sm"
              variant="outline"
              className="w-full text-xs min-h-[38px]"
            >
              Manage Accounts & Wallets
            </Button>
          </Card>

          {/* Asset & Liability Overview */}
          <Card variant="default" padding="none" radius="3xl" className="p-5 sm:p-6">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <Building2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white tracking-tight">Portfolio Split</h3>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('portfolio')}
                className="text-xs font-medium text-violet-600 hover:text-violet-500 dark:text-violet-400 dark:hover:text-violet-300 transition-colors cursor-pointer flex items-center gap-1"
              >
                Portfolio &rarr;
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <Card variant="subtle" padding="none" radius="xl" className="flex items-center justify-between p-3">
                <span className="text-slate-500 dark:text-slate-400">Physical / Valuables</span>
                <span className="font-mono font-bold text-slate-900 dark:text-slate-200">
                  {formatCurrency(summary.physicalAssetsValue, currency)}
                </span>
              </Card>

              <Card variant="subtle" padding="none" radius="xl" className="flex items-center justify-between p-3">
                <span className="text-slate-500 dark:text-slate-400">Total Loans Outstanding</span>
                <span className="font-mono font-bold text-rose-600 dark:text-rose-400">
                  {formatCurrency(summary.totalLiabilities, currency)}
                </span>
              </Card>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-2">
              <Button onClick={() => onNavigate('portfolio')} size="sm" variant="ghost" className="text-xs min-h-[36px]">
                Portfolio
              </Button>
              <Button onClick={() => onNavigate('sip-schedule')} size="sm" variant="ghost" className="text-xs min-h-[36px]">
                SIP Schedule
              </Button>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
};

import React, { useState, useEffect } from 'react';
import {
  PortfolioSummary,
  PortfolioAllocationResponse,
  InvestmentHolding,
  InvestmentTransaction,
} from '../../../types/index.ts';
import { Button } from '../../../components/common/Button.tsx';
import { Badge } from '../../../components/common/Badge.tsx';
import { Card } from '../../../components/common/Card.tsx';
import { EmptyState } from '../../../components/common/EmptyState.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { api } from '../../../services/api.ts';
import { formatCurrency, formatDate } from '../../../utils/formatters.ts';
import { Tooltip } from '../../../components/common/Tooltip.tsx';
import { AssetAllocationDonutChart } from '../components/charts/AssetAllocationDonutChart.tsx';
import {
  getInvestmentTransactionTypeMeta,
  formatInvestmentTransactionDisplay,
} from '../utils/investmentTransactionTypes.ts';
import {
  TrendingUp,
  TrendingDown,
  Layers,
  Landmark,
  Plus,
  ArrowRight,
  Wallet,
  ArrowDownLeft,
  Loader2,
  AlertCircle,
  RefreshCw,
  Calendar,
  BarChart3,
  Target,
} from 'lucide-react';

interface InvestmentsOverviewProps {
  onNavigate: (view: any) => void;
  onOpenAccountModal: () => void;
  onOpenTransactionModal: () => void;
}

export const InvestmentsOverview: React.FC<InvestmentsOverviewProps> = ({
  onNavigate,
  onOpenAccountModal,
  onOpenTransactionModal,
}) => {
  const [summary, setSummary] = useState<PortfolioSummary | null>(null);
  const [allocation, setAllocation] = useState<PortfolioAllocationResponse | null>(null);
  const [recentHoldings, setRecentHoldings] = useState<InvestmentHolding[]>([]);
  const [recentTransactions, setRecentTransactions] = useState<InvestmentTransaction[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshingPrices, setIsRefreshingPrices] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const { success, error, info } = useToast();

  const loadData = async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const [sum, alloc, holds, txs] = await Promise.all([
        api.investments.getSummary(),
        api.investments.getAllocationByType(),
        api.investments.getHoldings({ includeInactive: false }),
        api.investments.getTransactions({ limit: 5 }),
      ]);
      setSummary(sum);
      setAllocation(alloc);
      setRecentHoldings(holds || []);
      setRecentTransactions(txs?.items || (Array.isArray(txs) ? txs : []));
    } catch (err: any) {
      const msg = err.message || 'Failed to load portfolio overview';
      setErrorMsg(msg);
      error(msg);
    } finally {
      setIsLoading(false);
    }
  };

  const handleRefreshPrices = async () => {
    setIsRefreshingPrices(true);
    try {
      const res = await api.investments.refreshHoldingsPrices();
      if (res.updated > 0) {
        success(`Refreshed prices for ${res.updated} instrument${res.updated > 1 ? 's' : ''}`);
      } else if (res.failed > 0) {
        info('Market data temporarily unavailable from external providers. Existing prices retained.');
      } else {
        info('No instruments requiring automated price updates.');
      }
      await loadData();
    } catch (err: any) {
      error(err.message || 'Failed to refresh market prices');
    } finally {
      setIsRefreshingPrices(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  if (isLoading) {
    return (
      <div className="py-20 flex flex-col items-center justify-center text-slate-400">
        <Loader2 className="w-8 h-8 animate-spin text-violet-500 mb-3" />
        <p className="text-sm font-medium">Calculating portfolio valuation...</p>
      </div>
    );
  }

  if (errorMsg && !summary) {
    return (
      <Card variant="error" padding="lg" radius="2xl" className="p-8 text-center space-y-4 max-w-xl mx-auto my-8">
        <AlertCircle className="w-10 h-10 text-rose-500 dark:text-rose-400 mx-auto" />
        <h3 className="text-base font-semibold text-slate-900 dark:text-white">Unable to load investment data</h3>
        <p className="text-xs text-rose-700 dark:text-rose-300">{errorMsg}</p>
        <Button
          onClick={loadData}
          variant="outline"
          size="sm"
          leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
        >
          Try Again
        </Button>
      </Card>
    );
  }

  const hasInvestments = summary && (summary.holdingsCount > 0 || summary.accountsCount > 0);

  if (!hasInvestments) {
    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">Investments Overview</h1>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
              Multi-asset portfolio tracker, cost-basis accounting, and cash flow integration.
            </p>
          </div>
          <Button
            onClick={onOpenAccountModal}
            leftIcon={<Plus className="w-4 h-4" />}
            className="bg-violet-600 hover:bg-violet-500 text-white shadow-lg shadow-violet-600/20"
          >
            Add Investment Account
          </Button>
        </div>

        <EmptyState
          icon={<TrendingUp className="w-7 h-7 text-violet-600 dark:text-violet-400" />}
          title="No investments yet"
          description="Start building your wealth portfolio by connecting your broker, depository, or mutual fund accounts."
          actionLabel="Add Investment Account"
          onAction={onOpenAccountModal}
        />
      </div>
    );
  }

  const totalInv = parseFloat(summary?.totalInvested || '0');
  const currentVal = parseFloat(summary?.currentValue || '0');
  const unrealizedPnl = parseFloat(summary?.unrealizedPnl || String(currentVal - totalInv));
  const realizedPnl = parseFloat(summary?.realizedPnl || '0');
  const capitalPnl = parseFloat(summary?.capitalPnl || summary?.totalPnl || String(realizedPnl + unrealizedPnl));
  const dividendIncome = parseFloat(summary?.dividendIncome || summary?.totalDividendIncome || '0');
  const interestIncome = parseFloat(summary?.interestIncome || summary?.totalInterestIncome || '0');
  const investmentIncome = parseFloat(summary?.investmentIncome || String(dividendIncome + interestIncome));
  const totalGain = parseFloat(summary?.totalGain || summary?.totalReturnsWithIncome || String(capitalPnl + investmentIncome));
  const rawAbsoluteReturnPct = summary?.absoluteReturnPct ?? summary?.absoluteReturnPercentage ?? 0;
  const absoluteReturnPct = typeof rawAbsoluteReturnPct === 'number' ? rawAbsoluteReturnPct : (Number(rawAbsoluteReturnPct) || 0);
  
  const isUnrealizedProfit = unrealizedPnl >= 0;
  const isRealizedProfit = realizedPnl >= 0;
  const isCapitalPnlPositive = capitalPnl >= 0;
  const isTotalGainPositive = totalGain >= 0;

  return (
    <div className="space-y-8">
      {/* Top Header & Quick Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">Investments Overview</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Portfolio valuation across {summary.accountsCount} account{summary.accountsCount !== 1 ? 's' : ''} & {summary.holdingsCount} active holding{summary.holdingsCount !== 1 ? 's' : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            variant="outline"
            size="sm"
            onClick={handleRefreshPrices}
            disabled={isRefreshingPrices || !summary || summary.holdingsCount === 0}
            leftIcon={
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingPrices ? 'animate-spin text-violet-600 dark:text-violet-400' : 'text-slate-600 dark:text-slate-300'}`} />
            }
            className="border-slate-200 dark:border-white/[0.08] hover:bg-slate-100 dark:hover:bg-white/[0.04]"
          >
            {isRefreshingPrices ? 'Refreshing Daily Prices...' : 'Refresh Daily Prices'}
          </Button>
          <Button
            id="btn-goto-analytics"
            data-testid="btn-goto-analytics"
            variant="outline"
            size="sm"
            onClick={() => onNavigate('investments-analytics')}
            leftIcon={<BarChart3 className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />}
            className="border-violet-500/30 text-violet-700 dark:text-violet-300 hover:bg-violet-500/10 cursor-pointer"
          >
            Analytics
          </Button>
          <Button
            id="btn-goto-sip-schedule"
            data-testid="btn-goto-sip-schedule"
            variant="outline"
            size="sm"
            onClick={() => onNavigate('investments-sips')}
            leftIcon={<Calendar className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />}
            className="border-slate-200 dark:border-white/[0.08] hover:bg-slate-100 dark:hover:bg-white/[0.04]"
          >
            SIP Schedule
          </Button>
          <Button
            id="btn-goto-goals"
            data-testid="btn-goto-goals"
            variant="outline"
            size="sm"
            onClick={() => onNavigate('goals')}
            leftIcon={<Target className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />}
            className="border-violet-500/30 text-violet-700 dark:text-violet-300 hover:bg-violet-500/10 cursor-pointer"
          >
            Goals
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={onOpenAccountModal}
            leftIcon={<Landmark className="w-3.5 h-3.5 text-slate-600 dark:text-slate-300" />}
            className="border-slate-200 dark:border-white/[0.08] hover:bg-slate-100 dark:hover:bg-white/[0.04]"
          >
            Add Account
          </Button>
          <Button
            size="sm"
            onClick={onOpenTransactionModal}
            leftIcon={<Plus className="w-3.5 h-3.5" />}
            className="bg-violet-600 hover:bg-violet-500 text-white shadow-lg shadow-violet-600/20"
          >
            Record Trade / Cash
          </Button>
        </div>
      </div>

      {/* Primary Financial Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Current Portfolio Value */}
        <Card variant="default" padding="md" radius="2xl" className="relative overflow-hidden">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
            <div className="flex items-center gap-1.5">
              <span>Portfolio Value</span>
              <Tooltip
                content="Current estimated market value of all active investment holdings."
                label="Portfolio Value explanation"
              />
            </div>
            <Wallet className="w-4 h-4 text-violet-600 dark:text-violet-400" />
          </div>
          <div className="text-2xl lg:text-3xl font-bold font-mono text-slate-900 dark:text-white tracking-tight">
            {formatCurrency(currentVal)}
          </div>
          <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between">
            <span className="font-mono text-slate-700 dark:text-slate-300">Invested: {formatCurrency(totalInv)}</span>
            <span className="text-[11px] text-slate-400 dark:text-slate-500 font-mono">{summary.holdingsCount} assets</span>
          </div>
        </Card>

        {/* Unrealized P&L */}
        <Card variant="default" padding="md" radius="2xl" className="relative overflow-hidden">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
            <div className="flex items-center gap-1.5">
              <span>Unrealized P&L</span>
              <Tooltip
                content="Gain or loss on investments that you still hold, based on current value versus invested cost."
                label="Unrealized P&L explanation"
              />
            </div>
            {isUnrealizedProfit ? (
              <TrendingUp className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <TrendingDown className="w-4 h-4 text-rose-600 dark:text-rose-400" />
            )}
          </div>
          <div
            className={`text-2xl lg:text-3xl font-bold font-mono tracking-tight ${
              isUnrealizedProfit ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {isUnrealizedProfit ? '+' : ''}
            {formatCurrency(unrealizedPnl)}
          </div>
          <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between">
            <span className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">Open positions</span>
            {totalInv > 0 && (
              <span
                className={`font-semibold font-mono text-[11px] px-1.5 py-0.5 rounded ${
                  isUnrealizedProfit ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                }`}
              >
                {isUnrealizedProfit ? '+' : ''}
                {((unrealizedPnl / totalInv) * 100).toFixed(2)}%
              </span>
            )}
          </div>
        </Card>

        {/* Realized P&L */}
        <Card variant="default" padding="md" radius="2xl" className="relative overflow-hidden">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
            <div className="flex items-center gap-1.5">
              <span>Realized P&L</span>
              <Tooltip
                content="Profit or loss already realized from investments that have been sold."
                label="Realized P&L explanation"
              />
            </div>
            {realizedPnl === 0 ? (
              <Layers className="w-4 h-4 text-slate-400" />
            ) : isRealizedProfit ? (
              <TrendingUp className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <TrendingDown className="w-4 h-4 text-rose-600 dark:text-rose-400" />
            )}
          </div>
          <div
            className={`text-2xl lg:text-3xl font-bold font-mono tracking-tight ${
              realizedPnl === 0 ? 'text-slate-700 dark:text-slate-300' : isRealizedProfit ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {realizedPnl > 0 ? '+' : ''}
            {formatCurrency(realizedPnl)}
          </div>
          <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between">
            <span className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">Closed & sold trades</span>
          </div>
        </Card>

        {/* Capital P&L (Realized + Unrealized) */}
        <Card variant="default" padding="md" radius="2xl" className="relative overflow-hidden">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
            <div className="flex items-center gap-1.5">
              <span>Capital P&L</span>
              <Tooltip
                content="Realized P&L + Unrealized P&L."
                label="Capital P&L explanation"
                align="right"
              />
            </div>
            {isCapitalPnlPositive ? (
              <TrendingUp className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <TrendingDown className="w-4 h-4 text-rose-600 dark:text-rose-400" />
            )}
          </div>
          <div
            className={`text-2xl lg:text-3xl font-bold font-mono tracking-tight ${
              isCapitalPnlPositive ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {isCapitalPnlPositive ? '+' : ''}
            {formatCurrency(capitalPnl)}
          </div>
          <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between">
            <span className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">Realized + Unrealized</span>
          </div>
        </Card>
      </div>

      {/* Secondary Income & Total Gain Performance Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
        {/* Dividend Income */}
        <Card variant="default" padding="sm" radius="2xl" className="space-y-1">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <span>Dividend Income</span>
              <Tooltip
                content="Income received from dividends."
                label="Dividend Income explanation"
              />
            </div>
            <ArrowDownLeft className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400" />
          </div>
          <div className="text-lg font-bold font-mono text-cyan-600 dark:text-cyan-400">
            {formatCurrency(dividendIncome)}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Excludes capital P&L</div>
        </Card>

        {/* Interest Income */}
        <Card variant="default" padding="sm" radius="2xl" className="space-y-1">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <span>Interest Income</span>
              <Tooltip
                content="Interest received from eligible investments."
                label="Interest Income explanation"
              />
            </div>
            <ArrowDownLeft className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
          </div>
          <div className="text-lg font-bold font-mono text-amber-600 dark:text-amber-400">
            {formatCurrency(interestIncome)}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">FD/Bond/Cash Interest</div>
        </Card>

        {/* Total Gain */}
        <Card variant="default" padding="sm" radius="2xl" className="space-y-1">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <span>Total Gain</span>
              <Tooltip
                content="Capital P&L + investment income."
                label="Total Gain explanation"
              />
            </div>
            {isTotalGainPositive ? (
              <TrendingUp className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <TrendingDown className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
            )}
          </div>
          <div
            className={`text-lg font-bold font-mono ${
              isTotalGainPositive ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {isTotalGainPositive ? '+' : ''}
            {formatCurrency(totalGain)}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Capital P&L + Income</div>
        </Card>

        {/* Absolute Return % */}
        <Card variant="default" padding="sm" radius="2xl" className="space-y-1">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <span>Absolute Return %</span>
              <Tooltip
                content="Total gain expressed as a percentage of total capital contributed."
                label="Absolute Return % explanation"
              />
            </div>
            <TrendingUp className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />
          </div>
          <div
            className={`text-lg font-bold font-mono ${
              absoluteReturnPct >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {absoluteReturnPct >= 0 ? '+' : ''}
            {absoluteReturnPct.toFixed(2)}%
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Total Gain / Contributed Capital</div>
        </Card>

        {/* Annualized XIRR */}
        <Card variant="default" padding="sm" radius="2xl" className="space-y-1">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <span>XIRR (Annualized)</span>
              <Tooltip
                content="Annualized return that accounts for the timing and size of your cash flows."
                label="XIRR explanation"
                align="right"
              />
            </div>
            <TrendingUp className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
          </div>
          <div
            className={`text-lg font-bold font-mono ${
              summary?.xirrPct !== null && summary?.xirrPct !== undefined
                ? summary.xirrPct >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            {summary?.xirrPct !== null && summary?.xirrPct !== undefined ? (
              <>
                {summary.xirrPct >= 0 ? '+' : ''}
                {summary.xirrPct.toFixed(2)}% p.a.
              </>
            ) : (
              '—'
            )}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            {summary?.xirrStatus === 'SUCCESS'
              ? 'Dated Cash Flows Annualized'
              : summary?.xirrStatus === 'INSUFFICIENT_CASH_FLOWS'
              ? 'Insufficient investment history'
              : summary?.xirrStatus === 'SAME_DAY_CASH_FLOWS'
              ? 'Same-day cash flows'
              : summary?.xirrStatus === 'NO_ROOT'
              ? 'No convergent root'
              : summary?.xirrStatus === 'AMBIGUOUS'
              ? 'Multiple return rates'
              : summary?.xirrStatus === 'NUMERICAL_FAILURE'
              ? 'Numerical solver limit'
              : 'Calculation unavailable'}
          </div>
        </Card>
      </div>

      {/* Asset Allocation Donut Chart Section */}
      <AssetAllocationDonutChart
        allocation={allocation}
        isLoading={isLoading}
        onRetry={loadData}
      />

      {/* Bottom 2-Column: Recent Holdings & Recent Transactions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Top Holdings */}
        <Card variant="default" padding="lg" radius="2xl" className="space-y-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                <Layers className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
                Portfolio Holdings
              </h3>
              <button
                onClick={() => onNavigate('investments-holdings')}
                className="text-xs text-cyan-600 hover:text-cyan-700 dark:text-cyan-400 dark:hover:text-cyan-300 font-medium flex items-center gap-1 cursor-pointer"
              >
                View all ({recentHoldings.length}) <ArrowRight className="w-3 h-3" />
              </button>
            </div>

            {recentHoldings.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 py-6 text-center">No active holdings recorded.</p>
            ) : (
              <div className="space-y-2.5">
                {recentHoldings.slice(0, 4).map((holding) => {
                  const hPnl = parseFloat(holding.currentValue) - parseFloat(holding.investedAmount);
                  const isHpnlProfit = hPnl >= 0;
                  return (
                    <div
                      key={holding.id}
                      onClick={() => onNavigate('investments-holdings')}
                      className="p-3 rounded-xl bg-slate-50 hover:bg-slate-100/80 border border-slate-200 dark:bg-white/[0.02] dark:hover:bg-white/[0.04] dark:border-white/[0.05] flex items-center justify-between cursor-pointer transition-colors"
                    >
                      <div>
                        <div className="text-xs font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                          {holding.instrumentName}
                          {holding.symbol && (
                            <Badge variant="slate" size="sm">
                              {holding.symbol}
                            </Badge>
                          )}
                        </div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">
                          {holding.quantity} units • {holding.accountName}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-xs font-mono font-semibold text-slate-900 dark:text-slate-100">
                          {formatCurrency(holding.currentValue)}
                        </div>
                        <div
                          className={`text-[10px] font-mono font-medium ${
                            isHpnlProfit ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {isHpnlProfit ? '+' : ''}
                          {formatCurrency(hPnl)}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </Card>

        {/* Recent Investment Transactions */}
        <Card variant="default" padding="lg" radius="2xl" className="space-y-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                <ArrowDownLeft className="w-4 h-4 text-violet-600 dark:text-violet-400" />
                Recent Trades & Cash Flows
              </h3>
              <button
                onClick={() => onNavigate('investments-transactions')}
                className="text-xs text-violet-600 hover:text-violet-700 dark:text-violet-400 dark:hover:text-violet-300 font-medium flex items-center gap-1 cursor-pointer"
              >
                View ledger <ArrowRight className="w-3 h-3" />
              </button>
            </div>

            {recentTransactions.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 py-6 text-center">No trades recorded yet.</p>
            ) : (
              <div className="space-y-2.5">
                {recentTransactions.map((tx) => {
                  const typeMeta = getInvestmentTransactionTypeMeta(tx.transactionType);
                  const valueDisplay = formatInvestmentTransactionDisplay(tx);

                  return (
                    <div
                      key={tx.id}
                      className="p-3 rounded-xl bg-slate-50 border border-slate-200 dark:bg-white/[0.02] dark:border-white/[0.05] flex items-center justify-between"
                    >
                      <div className="flex items-center gap-2.5">
                        <Badge variant={typeMeta.badgeVariant} size="sm">
                          {typeMeta.label}
                        </Badge>
                        <div>
                          <div className="text-xs font-semibold text-slate-900 dark:text-white">
                            {tx.instrumentName || 'General Account Fee'}
                          </div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">
                            {formatDate(tx.transactionDate)} • {tx.accountName}
                          </div>
                        </div>
                      </div>

                      <div className="text-right">
                        <div
                          className={`text-xs font-mono font-semibold ${
                            valueDisplay.isUnitDisplay
                              ? 'text-violet-700 dark:text-violet-300'
                              : 'text-slate-900 dark:text-slate-100'
                          }`}
                        >
                          {valueDisplay.primaryText}
                        </div>
                        {valueDisplay.secondaryText && (
                          <div className="text-[10px] text-slate-500 dark:text-slate-400 font-mono">
                            {valueDisplay.secondaryText}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
};

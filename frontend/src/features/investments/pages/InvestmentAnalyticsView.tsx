import React, { useState, useEffect } from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  Line,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip as RechartsTooltip,
  Legend,
} from 'recharts';
import {
  AnalyticsPeriod,
  InvestmentAnalyticsResponse,
  InvestmentAccount,
  PerformerHolding,
} from '../../../types/index.ts';
import { api } from '../../../services/api.ts';
import { formatCurrency, formatDate } from '../../../utils/formatters.ts';
import { Button } from '../../../components/common/Button.tsx';
import { Select } from '../../../components/common/Select.tsx';
import { Badge } from '../../../components/common/Badge.tsx';
import { Card } from '../../../components/common/Card.tsx';
import { Tooltip } from '../../../components/common/Tooltip.tsx';
import { EmptyState } from '../../../components/common/EmptyState.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { useTheme } from '../../../context/ThemeContext.tsx';
import { YearlyPerformanceSection } from '../components/YearlyPerformanceSection.tsx';
import {
  BarChart3,
  TrendingUp,
  TrendingDown,
  RefreshCw,
  Layers,
  Calendar,
  DollarSign,
  PieChart as PieChartIcon,
  AlertCircle,
  Clock,
  Coins,
  ArrowRightLeft,
  SlidersHorizontal,
} from 'lucide-react';

interface InvestmentAnalyticsViewProps {
  onNavigate?: (view: string) => void;
  currency?: string;
}

const PERIOD_OPTIONS: { label: string; value: AnalyticsPeriod }[] = [
  { label: '1M', value: '1M' },
  { label: '3M', value: '3M' },
  { label: '6M', value: '6M' },
  { label: '1Y', value: '1Y' },
  { label: '3Y', value: '3Y' },
  { label: '5Y', value: '5Y' },
  { label: 'ALL', value: 'ALL' },
];

const DONUT_COLORS = [
  '#8B5CF6', // Violet
  '#06B6D4', // Cyan
  '#10B981', // Emerald
  '#F59E0B', // Amber
  '#EC4899', // Pink
  '#6366F1', // Indigo
  '#F43F5E', // Rose
  '#3B82F6', // Blue
];

export const InvestmentAnalyticsView: React.FC<InvestmentAnalyticsViewProps> = ({
  onNavigate,
  currency = 'INR',
}) => {
  const { isDark } = useTheme();
  const [data, setData] = useState<InvestmentAnalyticsResponse | null>(null);
  const [accounts, setAccounts] = useState<InvestmentAccount[]>([]);
  const [selectedAccountId, setSelectedAccountId] = useState<string>('ALL');
  const [selectedPeriod, setSelectedPeriod] = useState<AnalyticsPeriod>('1Y');
  const [allocationTab, setAllocationTab] = useState<'type' | 'account' | 'instrument'>('type');
  const [performerTab, setPerformerTab] = useState<'top' | 'bottom' | 'all'>('top');
  const [performerSort, setPerformerSort] = useState<'return' | 'gain'>('return');

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const { error } = useToast();

  const loadData = async (isManualRefresh = false) => {
    if (isManualRefresh) {
      setIsRefreshing(true);
    } else {
      setIsLoading(true);
    }
    setErrorMsg(null);

    try {
      const [analyticsRes, accsRes] = await Promise.all([
        api.investments.getAnalytics({
          period: selectedPeriod,
          accountId: selectedAccountId === 'ALL' ? undefined : selectedAccountId,
        }),
        api.investments.getAccounts(false),
      ]);

      setData(analyticsRes);
      setAccounts(accsRes || []);
    } catch (err: any) {
      const msg = err.message || 'Failed to load investment analytics';
      setErrorMsg(msg);
      error(msg);
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [selectedPeriod, selectedAccountId]);

  if (isLoading) {
    return (
      <div className="py-24 flex flex-col items-center justify-center text-slate-400 space-y-4">
        <div className="w-10 h-10 rounded-full border-2 border-violet-500/20 border-t-violet-500 animate-spin" />
        <p className="text-sm font-medium">Computing portfolio performance and analytics...</p>
      </div>
    );
  }

  if (errorMsg && !data) {
    return (
      <Card variant="error" padding="lg" radius="2xl" className="p-8 text-center space-y-4 max-w-xl mx-auto my-8">
        <AlertCircle className="w-10 h-10 text-rose-500 dark:text-rose-400 mx-auto" />
        <h3 className="text-base font-semibold text-slate-900 dark:text-white">Unable to load analytics</h3>
        <p className="text-xs text-rose-700 dark:text-rose-300">{errorMsg}</p>
        <Button
          onClick={() => loadData(true)}
          variant="outline"
          size="sm"
          leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
        >
          Try Again
        </Button>
      </Card>
    );
  }

  const summary = data?.summary;
  const performance = data?.performanceOverTime;
  const returnBreakdown = data?.returnBreakdown;
  const allocation = data?.assetAllocation;
  const performers = data?.performers;
  const activity = data?.activity;

  const totalInv = parseFloat(summary?.totalInvested || '0');
  const currentVal = parseFloat(summary?.currentValue || '0');
  const unrealizedPnl = parseFloat(summary?.unrealizedPnl || '0');
  const realizedPnl = parseFloat(summary?.realizedPnl || '0');
  const capitalPnl = parseFloat(summary?.capitalPnl || summary?.totalPnl || '0');
  const dividendIncome = parseFloat(summary?.dividendIncome || '0');
  const interestIncome = parseFloat(summary?.interestIncome || '0');
  const totalGain = parseFloat(summary?.totalGain || '0');

  const isTotalGainProfit = totalGain >= 0;
  const isCapitalProfit = capitalPnl >= 0;

  // Custom Tooltip for Timeline Chart
  const CustomTimelineTooltip = ({ active, payload, label }: any) => {
    if (active && payload && payload.length) {
      const pt = payload[0].payload;
      const isProf = parseFloat(pt.netPnl) >= 0;
      return (
        <div className="surface-tooltip backdrop-blur-md p-3.5 rounded-xl text-left min-w-[190px]">
          <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-2">{formatDate(label)}</div>
          <div className="space-y-1.5 text-xs font-mono">
            <div className="flex justify-between items-center gap-4">
              <span className="text-slate-500 dark:text-slate-400 text-[11px]">Portfolio Value:</span>
              <span className="font-bold text-slate-900 dark:text-white">{formatCurrency(pt.portfolioValue, currency)}</span>
            </div>
            <div className="flex justify-between items-center gap-4">
              <span className="text-slate-500 dark:text-slate-400 text-[11px]">Invested Capital:</span>
              <span className="text-slate-700 dark:text-slate-300">{formatCurrency(pt.investedAmount, currency)}</span>
            </div>
            <div className="pt-1.5 mt-1 border-t border-slate-200 dark:border-white/[0.08] flex justify-between items-center gap-4">
              <span className="text-slate-500 dark:text-slate-400 text-[11px]">Net P&L:</span>
              <span className={`font-bold ${isProf ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                {isProf ? '+' : ''}
                {formatCurrency(pt.netPnl, currency)}
                {pt.returnPct !== null && ` (${pt.returnPct > 0 ? '+' : ''}${pt.returnPct}%)`}
              </span>
            </div>
          </div>
        </div>
      );
    }
    return null;
  };

  // Performers table data selection & sorting
  let displayedPerformers: PerformerHolding[] = [];
  if (performerTab === 'top') {
    displayedPerformers = performers?.top || [];
  } else if (performerTab === 'bottom') {
    displayedPerformers = performers?.bottom || [];
  } else {
    displayedPerformers = [...(performers?.allRanked || [])];
  }

  if (performerSort === 'gain') {
    displayedPerformers = [...displayedPerformers].sort(
      (a, b) => parseFloat(b.totalGain) - parseFloat(a.totalGain)
    );
  } else {
    displayedPerformers = [...displayedPerformers].sort((a, b) => {
      const aVal = a.returnPct ?? parseFloat(a.totalGain);
      const bVal = b.returnPct ?? parseFloat(b.totalGain);
      return bVal - aVal;
    });
  }

  // Active Donut Data based on Sub-tab
  let donutData: Array<{ name: string; value: number; color: string; count?: number; invested?: number }> = [];
  if (allocationTab === 'type') {
    donutData = (allocation?.byAssetType?.allocations || []).map((item, idx) => ({
      name: item.label,
      value: item.currentValue,
      color: item.color || DONUT_COLORS[idx % DONUT_COLORS.length],
      count: item.count,
      invested: item.investedAmount,
    }));
  } else if (allocationTab === 'account') {
    donutData = (allocation?.byAccount?.accounts || []).map((item, idx) => ({
      name: item.accountName,
      value: parseFloat(item.currentValue || '0'),
      color: DONUT_COLORS[idx % DONUT_COLORS.length],
      count: item.holdingsCount,
      invested: parseFloat(item.totalInvested || '0'),
    }));
  } else {
    donutData = (allocation?.byInstrument?.instruments || []).map((item, idx) => ({
      name: item.symbol || item.name,
      value: parseFloat(item.currentValue || '0'),
      color: item.color || DONUT_COLORS[idx % DONUT_COLORS.length],
      invested: parseFloat(item.investedAmount || '0'),
    }));
  }

  return (
    <div className="space-y-6">
      {/* 1. Page Header & Global Controls */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-violet-500/10 border border-violet-500/20 text-violet-600 dark:text-violet-400">
              <BarChart3 className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2">
                Investment Analytics
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Time-weighted performance, asset distribution, return decomposition, and cash flows.
              </p>
            </div>
          </div>
        </div>

        {/* Global Filter Bar */}
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Account Filter */}
          <div className="w-48">
            <Select
              id="analytics-account-select"
              value={selectedAccountId}
              onChange={(e) => setSelectedAccountId(e.target.value)}
              className="text-xs py-1.5"
            >
              <option value="ALL">All Accounts</option>
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name} ({acc.platform})
                </option>
              ))}
            </Select>
          </div>

          {/* Period Selector Chips */}
          <div className="flex items-center bg-slate-100 dark:bg-[#0F1118] p-1 rounded-xl border border-slate-200/90 dark:border-white/[0.08]">
            {PERIOD_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                id={`period-chip-${opt.value}`}
                onClick={() => setSelectedPeriod(opt.value)}
                className={`px-2.5 py-1 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                  selectedPeriod === opt.value
                    ? 'bg-violet-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-white/[0.04]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Refresh Button */}
          <Button
            id="analytics-refresh-btn"
            variant="outline"
            size="sm"
            onClick={() => loadData(true)}
            disabled={isRefreshing}
            leftIcon={<RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />}
            className="cursor-pointer"
          >
            Refresh
          </Button>
        </div>
      </div>

      {/* 2. Top Metric Cards Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        {/* Portfolio Value */}
        <Card variant="default" padding="md" radius="2xl" className="relative overflow-hidden">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
            <span>Portfolio Value</span>
            <DollarSign className="w-4 h-4 text-violet-600 dark:text-violet-400" />
          </div>
          <div className="text-2xl lg:text-3xl font-bold font-mono tracking-tight text-slate-900 dark:text-white">
            {formatCurrency(currentVal, currency)}
          </div>
          <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between">
            <span className="text-[11px] font-mono">{summary?.holdingsCount || 0} active holdings</span>
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">{summary?.accountsCount || 0} accounts</span>
          </div>
        </Card>

        {/* Total Invested */}
        <Card variant="default" padding="md" radius="2xl" className="relative overflow-hidden">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
            <span>Invested Cost</span>
            <Coins className="w-4 h-4 text-slate-500 dark:text-slate-400" />
          </div>
          <div className="text-2xl lg:text-3xl font-bold font-mono tracking-tight text-slate-900 dark:text-slate-100">
            {formatCurrency(totalInv, currency)}
          </div>
          <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between">
            <span className="text-[11px] font-mono">Weighted cost basis</span>
          </div>
        </Card>

        {/* Total Gain (Capital + Income) */}
        <Card variant="default" padding="md" radius="2xl" className="relative overflow-hidden">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
            <div className="flex items-center gap-1.5">
              <span>Total Gain</span>
              <Tooltip
                content="Comprehensive gain = Capital Gain (Realized + Unrealized) + Total Income (Dividends + Interest)."
                label="Total gain explanation"
              />
            </div>
            {isTotalGainProfit ? (
              <TrendingUp className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <TrendingDown className="w-4 h-4 text-rose-600 dark:text-rose-400" />
            )}
          </div>
          <div
            className={`text-2xl lg:text-3xl font-bold font-mono tracking-tight ${
              isTotalGainProfit ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {isTotalGainProfit ? '+' : ''}
            {formatCurrency(totalGain, currency)}
          </div>
          <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between">
            <span className="text-[11px] font-mono">Capital + Income</span>
            {totalInv > 0 && (
              <span
                className={`font-semibold font-mono text-[11px] px-1.5 py-0.5 rounded ${
                  isTotalGainProfit ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' : 'bg-rose-500/10 text-rose-700 dark:text-rose-400'
                }`}
              >
                {isTotalGainProfit ? '+' : ''}
                {((totalGain / totalInv) * 100).toFixed(2)}%
              </span>
            )}
          </div>
        </Card>

        {/* Capital P&L (Realized + Unrealized) */}
        <Card variant="default" padding="md" radius="2xl" className="relative overflow-hidden">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
            <div className="flex items-center gap-1.5">
              <span>Capital P&L</span>
              <Tooltip
                content="Pure asset price gain/loss: Realized P&L from sold trades plus Unrealized P&L from open positions."
                label="Capital P&L explanation"
              />
            </div>
            {isCapitalProfit ? (
              <TrendingUp className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <TrendingDown className="w-4 h-4 text-rose-600 dark:text-rose-400" />
            )}
          </div>
          <div
            className={`text-2xl lg:text-3xl font-bold font-mono tracking-tight ${
              isCapitalProfit ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {isCapitalProfit ? '+' : ''}
            {formatCurrency(capitalPnl, currency)}
          </div>
          <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between">
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              Rl: {realizedPnl >= 0 ? '+' : ''}
              {formatCurrency(realizedPnl, currency)}
            </span>
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              Unrl: {unrealizedPnl >= 0 ? '+' : ''}
              {formatCurrency(unrealizedPnl, currency)}
            </span>
          </div>
        </Card>

        {/* Portfolio XIRR */}
        <Card variant="default" padding="md" radius="2xl" className="relative overflow-hidden">
          <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
            <div className="flex items-center gap-1.5">
              <span>Portfolio XIRR</span>
              <Tooltip
                content="Exact Extended Internal Rate of Return taking into account dates and amounts of every cash inflow and outflow for the selected scope. This is a lifetime money-weighted return, distinct from period valuation change."
                label="XIRR explanation"
              />
            </div>
            <Clock className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
          </div>
          <div className="text-2xl lg:text-3xl font-bold font-mono tracking-tight text-cyan-600 dark:text-cyan-400">
            {summary?.xirrStatus === 'SUCCESS' && summary.xirrPct !== null ? (
              `${summary.xirrPct > 0 ? '+' : ''}${summary.xirrPct.toFixed(2)}%`
            ) : (
              <span className="text-base text-slate-500 dark:text-slate-400 font-normal">
                {summary?.xirrStatus === 'INSUFFICIENT_CASH_FLOWS' || summary?.xirrStatus === 'SAME_DAY_CASH_FLOWS'
                  ? 'Insufficient Data'
                  : 'Unavailable'}
              </span>
            )}
          </div>
          <div className="mt-2 text-xs flex items-center justify-between">
            <span className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">Annualized Return</span>
            <Badge
              variant={
                summary?.xirrStatus === 'SUCCESS'
                  ? 'emerald'
                  : summary?.xirrStatus === 'INSUFFICIENT_CASH_FLOWS' || summary?.xirrStatus === 'SAME_DAY_CASH_FLOWS'
                  ? 'slate'
                  : 'rose'
              }
              size="sm"
            >
              {summary?.xirrStatus === 'SUCCESS'
                ? 'Accurate'
                : summary?.xirrStatus === 'INSUFFICIENT_CASH_FLOWS' || summary?.xirrStatus === 'SAME_DAY_CASH_FLOWS'
                ? 'Needs 2+ Dates'
                : 'Error'}
            </Badge>
          </div>
        </Card>
      </div>

      {/* 3. Performance Over Time Interactive Chart */}
      <Card variant="default" padding="lg" radius="2xl" className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-violet-600 dark:text-violet-400" />
              Portfolio Valuation vs Invested Capital
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Tracking net portfolio value relative to cumulative invested capital over time.
            </p>
          </div>

          {(performance?.status === 'AVAILABLE' || performance?.status === 'ESTIMATED') && (
            <div className="flex flex-wrap items-center gap-3 text-xs font-mono">
              <div className="flex items-center gap-1.5">
                <span className="w-3 h-0.5 bg-violet-500 dark:bg-violet-400 rounded-full" />
                <span className="text-slate-700 dark:text-slate-300">Portfolio Value</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-3 h-0.5 bg-slate-400 dark:bg-slate-500 rounded-full border-b border-dashed" />
                <span className="text-slate-500 dark:text-slate-400">Invested Capital</span>
              </div>
              {performance.isEstimated && (
                <Badge variant="amber" size="sm">
                  Estimated Prices
                </Badge>
              )}
              {performance.periodReturnPct !== null && (
                <div className="flex items-center gap-1">
                  <Badge
                    variant={performance.periodReturnPct >= 0 ? 'emerald' : 'rose'}
                    size="sm"
                  >
                    Period Value Change: {performance.periodReturnPct >= 0 ? '+' : ''}
                    {performance.periodReturnPct}%
                  </Badge>
                  <Tooltip
                    content="Period Value Change measures the percentage change in portfolio valuation between the start and end dates of this timeframe. It is distinct from money-weighted XIRR or lifetime absolute return."
                    label="Period return explanation"
                  />
                </div>
              )}
            </div>
          )}
        </div>

        {/* Estimation Notice if prices were estimated */}
        {performance?.isEstimated && (
          <div className="flex items-center gap-2 p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-700 dark:text-amber-300 text-xs">
            <AlertCircle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span>
              {performance.message ||
                'Some historical valuations are estimated using transaction execution prices because daily market quotes were unavailable for earlier dates.'}
            </span>
          </div>
        )}

        {/* Chart Content or Status Warning */}
        {(performance?.status === 'AVAILABLE' || performance?.status === 'ESTIMATED') && performance.points.length >= 2 ? (
          <div className="h-72 w-full pt-2">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={performance.points} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="colorVal" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#8B5CF6" stopOpacity={0.4} />
                    <stop offset="95%" stopColor="#8B5CF6" stopOpacity={0.0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke={isDark ? '#262A3B' : '#E2E8F0'} vertical={false} />
                <XAxis
                  dataKey="date"
                  stroke={isDark ? '#64748B' : '#94A3B8'}
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(val) => formatDate(val)}
                />
                <YAxis
                  stroke={isDark ? '#64748B' : '#94A3B8'}
                  fontSize={11}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(val) => `₹${(val / 1000).toFixed(0)}k`}
                />
                <RechartsTooltip content={<CustomTimelineTooltip />} />
                <Area
                  type="monotone"
                  dataKey="portfolioValue"
                  stroke="#8B5CF6"
                  strokeWidth={2.5}
                  fillOpacity={1}
                  fill="url(#colorVal)"
                  isAnimationActive={true}
                />
                <Line
                  type="monotone"
                  dataKey="investedAmount"
                  stroke="#64748B"
                  strokeWidth={1.5}
                  strokeDasharray="4 4"
                  dot={false}
                  isAnimationActive={true}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        ) : performance?.status === 'INSUFFICIENT_PRICE_DATA' ? (
          <div className="py-14 text-center p-6 rounded-xl bg-slate-50 dark:bg-white/[0.02] border border-slate-200 dark:border-white/[0.05] space-y-3">
            <AlertCircle className="w-8 h-8 text-amber-600 dark:text-amber-400 mx-auto" />
            <h4 className="text-sm font-semibold text-slate-900 dark:text-white">Insufficient Historical Price Data</h4>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              {performance.message ||
                'Recorded market price quotes are unavailable for holdings in this date range.'}
            </p>
          </div>
        ) : performance?.status === 'INSUFFICIENT_HISTORY' ? (
          <div className="py-14 text-center p-6 rounded-xl bg-slate-50 dark:bg-white/[0.02] border border-slate-200 dark:border-white/[0.05] space-y-3">
            <Calendar className="w-8 h-8 text-amber-600 dark:text-amber-400 mx-auto" />
            <h4 className="text-sm font-semibold text-slate-900 dark:text-white">Insufficient Historical Points</h4>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              Historical performance curves require trade or valuation data across at least two distinct calendar days.
              As you hold positions and prices update daily, your timeline curve will render automatically.
            </p>
          </div>
        ) : (
          <div className="py-14 text-center p-6 rounded-xl bg-slate-50 dark:bg-white/[0.02] border border-slate-200 dark:border-white/[0.05] space-y-3">
            <Layers className="w-8 h-8 text-slate-400 dark:text-slate-500 mx-auto" />
            <h4 className="text-sm font-semibold text-slate-900 dark:text-white">No Investment Data in Range</h4>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
              No transactions recorded for the selected account or timeframe.
            </p>
          </div>
        )}
      </Card>

      {/* 4. Return Breakdown & Cash Flow Decomposition */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Return Decomposition Card */}
        <Card variant="default" padding="lg" radius="2xl" className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <Coins className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              Return Breakdown
            </h3>
            <span className="text-xs font-mono font-semibold text-slate-700 dark:text-slate-300">
              Total: {isTotalGainProfit ? '+' : ''}
              {formatCurrency(totalGain, currency)}
            </span>
          </div>

          <p className="text-xs text-slate-500 dark:text-slate-400">
            Decomposition of total portfolio return into capital appreciation versus income generation.
          </p>

          {/* Visual Stacked Proportional Bar */}
          {totalGain !== 0 && (
            <div className="space-y-1.5 pt-2">
              <div className="h-3 w-full rounded-full bg-slate-100 dark:bg-white/[0.05] overflow-hidden flex">
                <div
                  style={{
                    width: `${Math.max(5, Math.min(95, returnBreakdown?.capitalGainPct || 50))}%`,
                  }}
                  className="h-full bg-violet-500 transition-all"
                  title={`Capital Gains: ${returnBreakdown?.capitalGainPct}%`}
                />
                <div
                  style={{
                    width: `${Math.max(5, Math.min(95, returnBreakdown?.incomePct || 50))}%`,
                  }}
                  className="h-full bg-emerald-500 transition-all"
                  title={`Income: ${returnBreakdown?.incomePct}%`}
                />
              </div>
              <div className="flex justify-between text-[11px] font-mono text-slate-500 dark:text-slate-400">
                <span className="flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-violet-500" />
                  Capital: {returnBreakdown?.capitalGainPct ?? 0}%
                </span>
                <span className="flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-emerald-500" />
                  Income: {returnBreakdown?.incomePct ?? 0}%
                </span>
              </div>
            </div>
          )}

          {/* Numerical Itemized Table */}
          <div className="space-y-2.5 pt-3 border-t border-slate-200 dark:border-white/[0.08] text-xs font-mono">
            <div className="flex justify-between items-center py-1">
              <span className="text-slate-500 dark:text-slate-400">Unrealized Capital P&L</span>
              <span className={`font-semibold ${unrealizedPnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                {unrealizedPnl >= 0 ? '+' : ''}
                {formatCurrency(returnBreakdown?.unrealizedGain || '0', currency)}
              </span>
            </div>
            <div className="flex justify-between items-center py-1">
              <span className="text-slate-500 dark:text-slate-400">Realized Capital Gains</span>
              <span className={`font-semibold ${realizedPnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                {realizedPnl >= 0 ? '+' : ''}
                {formatCurrency(returnBreakdown?.realizedGain || '0', currency)}
              </span>
            </div>
            <div className="flex justify-between items-center py-1 bg-slate-50 dark:bg-white/[0.02] px-2 rounded-lg">
              <span className="text-slate-700 dark:text-slate-300 font-semibold">Net Capital Gain</span>
              <span className={`font-bold ${capitalPnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                {capitalPnl >= 0 ? '+' : ''}
                {formatCurrency(returnBreakdown?.capitalGain || '0', currency)}
              </span>
            </div>
            <div className="flex justify-between items-center py-1">
              <span className="text-slate-500 dark:text-slate-400">Dividend Income</span>
              <span className="text-cyan-600 dark:text-cyan-400 font-semibold">
                +{formatCurrency(returnBreakdown?.dividendIncome || '0', currency)}
              </span>
            </div>
            <div className="flex justify-between items-center py-1">
              <span className="text-slate-500 dark:text-slate-400">Interest Income</span>
              <span className="text-cyan-600 dark:text-cyan-400 font-semibold">
                +{formatCurrency(returnBreakdown?.interestIncome || '0', currency)}
              </span>
            </div>
            <div className="flex justify-between items-center py-1.5 bg-violet-500/10 px-2 rounded-lg border border-violet-500/20">
              <span className="text-violet-700 dark:text-violet-300 font-bold">Total Gain</span>
              <span className={`font-bold ${isTotalGainProfit ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                {isTotalGainProfit ? '+' : ''}
                {formatCurrency(returnBreakdown?.totalGain || '0', currency)}
              </span>
            </div>
          </div>
        </Card>

        {/* Multi-Dimension Asset Allocation Section (Takes 2 Columns) */}
        <Card variant="default" padding="lg" radius="2xl" className="lg:col-span-2 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                <PieChartIcon className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
                Asset Distribution
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Breakdown by asset classification, brokerage account, and individual instruments.
              </p>
            </div>

            {/* Sub-tab switcher */}
            <div className="flex items-center bg-slate-100 dark:bg-white/[0.04] p-1 rounded-xl border border-slate-200/90 dark:border-white/[0.08]">
              <button
                onClick={() => setAllocationTab('type')}
                className={`px-3 py-1 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                  allocationTab === 'type'
                    ? 'bg-cyan-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                By Asset Type
              </button>
              <button
                onClick={() => setAllocationTab('account')}
                className={`px-3 py-1 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                  allocationTab === 'account'
                    ? 'bg-cyan-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                By Account
              </button>
              <button
                onClick={() => setAllocationTab('instrument')}
                className={`px-3 py-1 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                  allocationTab === 'instrument'
                    ? 'bg-cyan-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                By Instrument
              </button>
            </div>
          </div>

          {/* Donut Chart & Legend Table */}
          {donutData.length > 0 && currentVal > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-center pt-2">
              <div className="md:col-span-5 h-64 relative flex items-center justify-center">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={donutData}
                      cx="50%"
                      cy="50%"
                      innerRadius={60}
                      outerRadius={85}
                      paddingAngle={3}
                      dataKey="value"
                    >
                      {donutData.map((entry, index) => (
                        <Cell key={`cell-${index}`} fill={entry.color} stroke="none" />
                      ))}
                    </Pie>
                    <RechartsTooltip
                      content={({ active, payload }: any) => {
                        if (active && payload && payload.length) {
                          const item = payload[0].payload;
                          const pct = currentVal > 0 ? ((item.value / currentVal) * 100).toFixed(1) : '0';
                          return (
                            <div className="surface-tooltip backdrop-blur-md p-3 rounded-xl text-left">
                              <div className="text-xs font-semibold text-slate-900 dark:text-white mb-1 flex items-center gap-1.5">
                                <span className="w-2 h-2 rounded-full" style={{ backgroundColor: item.color }} />
                                {item.name}
                              </div>
                              <div className="text-sm font-bold font-mono text-slate-900 dark:text-slate-100">
                                {formatCurrency(item.value, currency)} ({pct}%)
                              </div>
                            </div>
                          );
                        }
                        return null;
                      }}
                    />
                  </PieChart>
                </ResponsiveContainer>
                {/* Center Value */}
                <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                  <span className="text-[10px] uppercase font-semibold text-slate-400 dark:text-slate-500 tracking-wider">Total</span>
                  <span className="text-sm font-bold font-mono text-slate-900 dark:text-white">
                    {formatCurrency(currentVal, currency)}
                  </span>
                </div>
              </div>

              {/* Items List */}
              <div className="md:col-span-7 space-y-2 max-h-64 overflow-y-auto pr-1">
                {donutData.map((item, idx) => {
                  const pct = currentVal > 0 ? ((item.value / currentVal) * 100).toFixed(1) : '0';
                  return (
                    <div
                      key={idx}
                      className="p-2.5 rounded-xl bg-slate-50 dark:bg-white/[0.02] border border-slate-200/80 dark:border-white/[0.04] flex items-center justify-between text-xs"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: item.color }}
                        />
                        <div className="truncate">
                          <span className="font-semibold text-slate-900 dark:text-white truncate block">{item.name}</span>
                          {item.invested !== undefined && (
                            <span className="text-[10px] text-slate-500 dark:text-slate-400 font-mono">
                              Cost: {formatCurrency(item.invested, currency)}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                          {formatCurrency(item.value, currency)}
                        </div>
                        <div className="text-[10px] font-mono text-cyan-600 dark:text-cyan-400 font-medium">{pct}%</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="py-12 text-center text-slate-500 dark:text-slate-400 text-xs">
              No asset allocation available for current selection.
            </div>
          )}
        </Card>
      </div>

      {/* 5. Top & Bottom Performers Table */}
      <Card variant="default" padding="lg" radius="2xl" className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              Holding Performance Ranking
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Identify key alpha generators and underperforming assets across your portfolio.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* View filter */}
            <div className="flex items-center bg-slate-100 dark:bg-white/[0.04] p-1 rounded-xl border border-slate-200/90 dark:border-white/[0.08]">
              <button
                onClick={() => setPerformerTab('top')}
                className={`px-3 py-1 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                  performerTab === 'top'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Top Gainers
              </button>
              <button
                onClick={() => setPerformerTab('bottom')}
                className={`px-3 py-1 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                  performerTab === 'bottom'
                    ? 'bg-rose-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Underperformers
              </button>
              <button
                onClick={() => setPerformerTab('all')}
                className={`px-3 py-1 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                  performerTab === 'all'
                    ? 'bg-violet-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                All Holdings ({performers?.allRanked.length || 0})
              </button>
            </div>

            {/* Sort toggle */}
            <div className="flex items-center bg-slate-100 dark:bg-white/[0.04] p-1 rounded-xl border border-slate-200/90 dark:border-white/[0.08]">
              <button
                onClick={() => setPerformerSort('return')}
                className={`px-2.5 py-1 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                  performerSort === 'return'
                    ? 'bg-white text-slate-900 border border-slate-200 shadow-xs dark:bg-[#1E2235] dark:text-white dark:border-white/[0.1]'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white border border-transparent'
                }`}
              >
                Return %
              </button>
              <button
                onClick={() => setPerformerSort('gain')}
                className={`px-2.5 py-1 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                  performerSort === 'gain'
                    ? 'bg-white text-slate-900 border border-slate-200 shadow-xs dark:bg-[#1E2235] dark:text-white dark:border-white/[0.1]'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white border border-transparent'
                }`}
              >
                Gain ({currency})
              </button>
            </div>
          </div>
        </div>

        {/* Table */}
        {displayedPerformers.length === 0 ? (
          <div className="py-12 text-center text-slate-500 dark:text-slate-400 text-xs">
            No holdings matching the current performance filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-white/[0.08] text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-4">Instrument</th>
                  <th className="py-3 px-4">Type / Account</th>
                  <th className="py-3 px-4 text-right">Invested Cost</th>
                  <th className="py-3 px-4 text-right">Current Value</th>
                  <th className="py-3 px-4 text-right">Unrealized P&L</th>
                  <th className="py-3 px-4 text-right">Total Gain</th>
                  <th className="py-3 px-4 text-right">Return %</th>
                  <th className="py-3 px-4 text-right">Weight</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-white/[0.04] text-xs">
                {displayedPerformers.map((item) => {
                  const unrlPnlNum = parseFloat(item.unrealizedPnl);
                  const totalGainNum = parseFloat(item.totalGain);
                  const isGainProf = totalGainNum >= 0;
                  const isUnrlProf = unrlPnlNum >= 0;

                  return (
                    <tr key={item.id} className="hover:bg-slate-50/80 dark:hover:bg-white/[0.02] transition-colors">
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                          {item.name}
                          {item.symbol && (
                            <Badge variant="slate" size="sm">
                              {item.symbol}
                            </Badge>
                          )}
                        </div>
                        {item.exchange && (
                          <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">{item.exchange}</div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-slate-500 dark:text-slate-400">
                        <div>
                          <Badge variant="slate" size="sm">
                            {item.instrumentType}
                          </Badge>
                        </div>
                        <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5">{item.accountName}</div>
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-slate-700 dark:text-slate-300">
                        {formatCurrency(item.investedAmount, currency)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-semibold text-slate-900 dark:text-white">
                        {formatCurrency(item.currentValue, currency)}
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-mono font-medium ${
                          isUnrlProf ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {isUnrlProf ? '+' : ''}
                        {formatCurrency(item.unrealizedPnl, currency)}
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-mono font-semibold ${
                          isGainProf ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {isGainProf ? '+' : ''}
                        {formatCurrency(item.totalGain, currency)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono">
                        {item.returnPct !== null ? (
                          <span
                            className={`font-semibold px-2 py-0.5 rounded text-[11px] ${
                              item.returnPct >= 0
                                ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                                : 'bg-rose-500/10 text-rose-700 dark:text-rose-400'
                            }`}
                          >
                            {item.returnPct > 0 ? '+' : ''}
                            {item.returnPct}%
                          </span>
                        ) : (
                          <span className="text-slate-400 dark:text-slate-500">—</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-slate-700 dark:text-slate-300">
                        <div className="text-xs font-semibold">{item.portfolioWeightPct}%</div>
                        <div className="w-12 h-1 bg-slate-200 dark:bg-white/[0.08] rounded-full ml-auto mt-1 overflow-hidden">
                          <div
                            className="h-full bg-cyan-500 dark:bg-cyan-400 rounded-full"
                            style={{ width: `${Math.min(100, item.portfolioWeightPct)}%` }}
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* 6. Investment Activity & Monthly Cash Flow Trends */}
      <Card variant="default" padding="lg" radius="2xl" className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <ArrowRightLeft className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
              Period Cash Flow & Investment Activity
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Inflows, withdrawal outflows, dividends, and systematic investment volume during the selected {selectedPeriod} period {selectedAccountId !== 'ALL' ? 'for the selected account' : 'across all accounts'}.
            </p>
          </div>
        </div>

        {/* Activity Badges Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <Card variant="subtle" padding="none" radius="xl" className="p-3.5 space-y-1">
            <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Total Inflows</div>
            <div className="text-base font-bold font-mono text-emerald-600 dark:text-emerald-400">
              {formatCurrency(activity?.totalContributions || '0', currency)}
            </div>
            <div className="text-[10px] text-slate-500 font-mono">{activity?.buyCount || 0} BUY trades</div>
          </Card>

          <Card variant="subtle" padding="none" radius="xl" className="p-3.5 space-y-1">
            <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Total Outflows</div>
            <div className="text-base font-bold font-mono text-rose-600 dark:text-rose-400">
              {formatCurrency(activity?.totalWithdrawals || '0', currency)}
            </div>
            <div className="text-[10px] text-slate-500 font-mono">{activity?.sellCount || 0} SELL trades</div>
          </Card>

          <Card variant="subtle" padding="none" radius="xl" className="p-3.5 space-y-1">
            <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Net Invested</div>
            <div className="text-base font-bold font-mono text-slate-900 dark:text-white">
              {formatCurrency(activity?.netInvestedCapital || '0', currency)}
            </div>
            <div className="text-[10px] text-slate-500 font-mono">Inflows minus Outflows</div>
          </Card>

          <Card variant="subtle" padding="none" radius="xl" className="p-3.5 space-y-1">
            <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Dividends</div>
            <div className="text-base font-bold font-mono text-cyan-600 dark:text-cyan-400">
              {formatCurrency(activity?.totalDividendIncome || '0', currency)}
            </div>
            <div className="text-[10px] text-slate-500 font-mono">{activity?.dividendCount || 0} payouts</div>
          </Card>

          <Card variant="subtle" padding="none" radius="xl" className="p-3.5 space-y-1">
            <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">SIP Volume</div>
            <div className="text-base font-bold font-mono text-violet-600 dark:text-violet-400">
              {formatCurrency(activity?.sipContributions || '0', currency)}
            </div>
            <div className="text-[10px] text-slate-500 font-mono">Auto-invested</div>
          </Card>

          <Card variant="subtle" padding="none" radius="xl" className="p-3.5 space-y-1">
            <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Fees & Taxes</div>
            <div className="text-base font-bold font-mono text-amber-600 dark:text-amber-400">
              {formatCurrency(activity?.totalFeesAndTaxes || '0', currency)}
            </div>
            <div className="text-[10px] text-slate-500 font-mono">Brokerage & STT</div>
          </Card>
        </div>

        {/* Monthly Activity Bar Chart */}
        {activity?.trends && activity.trends.length > 0 && (
          <div className="space-y-2 pt-2">
            <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-300">Monthly Cash Inflows vs Outflows</h4>
            <div className="h-60 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={activity.trends} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={isDark ? '#262A3B' : '#E2E8F0'} vertical={false} />
                  <XAxis dataKey="month" stroke={isDark ? '#64748B' : '#94A3B8'} fontSize={11} tickLine={false} axisLine={false} />
                  <YAxis
                    stroke={isDark ? '#64748B' : '#94A3B8'}
                    fontSize={11}
                    tickLine={false}
                    axisLine={false}
                    tickFormatter={(val) => `₹${(val / 1000).toFixed(0)}k`}
                  />
                  <RechartsTooltip
                    content={({ active, payload, label }: any) => {
                      if (active && payload && payload.length) {
                        const pt = payload[0].payload;
                        return (
                          <div className="surface-tooltip backdrop-blur-md p-3 rounded-xl text-left text-xs font-mono">
                            <div className="font-semibold text-slate-700 dark:text-slate-300 mb-1.5">{label}</div>
                            <div className="space-y-1">
                              <div className="text-emerald-600 dark:text-emerald-400">
                                Inflows: +{formatCurrency(pt.contributions, currency)}
                              </div>
                              <div className="text-rose-600 dark:text-rose-400">
                                Outflows: -{formatCurrency(pt.withdrawals, currency)}
                              </div>
                              <div className="text-cyan-600 dark:text-cyan-400">
                                Dividends: +{formatCurrency(pt.dividends, currency)}
                              </div>
                              <div className="pt-1 mt-1 border-t border-slate-200 dark:border-white/[0.08] text-slate-900 dark:text-white font-bold">
                                Net Flow: {parseFloat(pt.netFlow) >= 0 ? '+' : ''}
                                {formatCurrency(pt.netFlow, currency)}
                              </div>
                            </div>
                          </div>
                        );
                      }
                      return null;
                    }}
                  />
                  <Bar dataKey="contributions" fill="#10B981" radius={[4, 4, 0, 0]} name="Inflows" />
                  <Bar dataKey="withdrawals" fill="#F43F5E" radius={[4, 4, 0, 0]} name="Outflows" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}
      </Card>

      {/* 5. Yearly Investment Performance by Asset Category */}
      <YearlyPerformanceSection
        accountId={selectedAccountId}
        currency={currency}
      />
    </div>
  );
};

import React, { useState, useEffect, useCallback } from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip as RechartsTooltip,
  Legend,
} from 'recharts';
import {
  Calendar,
  TrendingUp,
  TrendingDown,
  Layers,
  ChevronDown,
  ChevronRight,
  AlertTriangle,
  Info,
  RefreshCw,
  Coins,
  DollarSign,
  PieChart as PieChartIcon,
} from 'lucide-react';
import {
  YearlyPerformanceResponse,
  YearlyCategoryPerformance,
  MultiYearComparisonItem,
} from '../../../types/index.ts';
import { api } from '../../../services/api.ts';
import { formatCurrency } from '../../../utils/formatters.ts';
import { Button } from '../../../components/common/Button.tsx';
import { Badge } from '../../../components/common/Badge.tsx';
import { Card } from '../../../components/common/Card.tsx';
import { EmptyState } from '../../../components/common/EmptyState.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { useTheme } from '../../../context/ThemeContext.tsx';

interface YearlyPerformanceSectionProps {
  accountId?: string;
  currency?: string;
}

const ASSET_CLASS_FILTERS = [
  { label: 'All Asset Classes', value: 'ALL' },
  { label: 'Equity', value: 'Equity' },
  { label: 'Debt', value: 'Debt' },
  { label: 'Gold', value: 'Gold' },
  { label: 'Silver', value: 'Silver' },
  { label: 'Cash / Liquid', value: 'Cash / Liquid' },
];

export const YearlyPerformanceSection: React.FC<YearlyPerformanceSectionProps> = ({
  accountId,
  currency = 'INR',
}) => {
  const { isDark } = useTheme();
  const [data, setData] = useState<YearlyPerformanceResponse | null>(null);
  const [selectedYear, setSelectedYear] = useState<number>(new Date().getUTCFullYear());
  const [selectedAssetClass, setSelectedAssetClass] = useState<string>('ALL');
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({});
  const [activeTab, setActiveTab] = useState<'categories' | 'multiYear'>('categories');
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const { error } = useToast();

  const loadData = useCallback(
    async (isManual = false) => {
      if (isManual) setIsRefreshing(true);
      else setIsLoading(true);
      setErrorMsg(null);

      try {
        const effectiveAccountId = accountId && accountId !== 'ALL' ? accountId : undefined;
        const effectiveAssetClass = selectedAssetClass !== 'ALL' ? selectedAssetClass : undefined;

        const res = await api.investments.getYearlyPerformance({
          year: selectedYear,
          accountId: effectiveAccountId,
          assetClass: effectiveAssetClass,
        });

        if (res && res.summary) {
          setData(res);
          if (res.selectedYear && res.selectedYear !== selectedYear) {
            setSelectedYear(res.selectedYear);
          }
        } else {
          throw new Error('Failed to fetch yearly performance data');
        }
      } catch (err: any) {
        console.error('Failed to load yearly performance:', err);
        setErrorMsg(err.message || 'Unable to calculate yearly performance');
        error(err.message || 'Failed to load yearly performance');
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [accountId, selectedYear, selectedAssetClass, error]
  );

  useEffect(() => {
    loadData();
  }, [loadData]);

  const toggleRow = (key: string) => {
    setExpandedRows((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  };

  const getAssetClassBadge = (assetClass: string) => {
    switch (assetClass) {
      case 'Equity':
        return <Badge variant="indigo">Equity</Badge>;
      case 'Debt':
        return <Badge variant="slate">Debt</Badge>;
      case 'Gold':
        return <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-500/10 dark:text-amber-300 dark:border-amber-500/20">Gold</span>;
      case 'Silver':
        return <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium bg-slate-100 text-slate-700 border border-slate-200 dark:bg-slate-400/10 dark:text-slate-300 dark:border-slate-400/20">Silver</span>;
      case 'Cash / Liquid':
        return <Badge variant="success">Cash / Liquid</Badge>;
      default:
        return <Badge variant="slate">{assetClass}</Badge>;
    }
  };

  return (
    <Card variant="default" padding="none" radius="2xl" className="p-5 lg:p-6 space-y-6 relative overflow-hidden">
      {/* Background Decorative Glow */}
      <div className="absolute top-0 right-1/4 w-96 h-32 bg-indigo-500/5 blur-3xl pointer-events-none rounded-full" />

      {/* Header & Controls */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-200 dark:border-white/[0.08] pb-5">
        <div>
          <div className="flex items-center gap-2">
            <Calendar className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
            <h3 className="text-lg font-bold text-slate-900 dark:text-white tracking-tight">
              Yearly Investment Performance by Asset Category
            </h3>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Historical year-end valuation, point-in-time cash-flow-adjusted returns, and asset category breakdown.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Year Selector */}
          <div className="flex items-center gap-1.5 bg-slate-50 dark:bg-white/[0.04] border border-slate-200 dark:border-white/[0.08] rounded-xl px-3 py-1.5">
            <span className="text-xs text-slate-500 dark:text-slate-400 font-medium">Year:</span>
            <select
              value={selectedYear}
              onChange={(e) => setSelectedYear(Number(e.target.value))}
              disabled={isLoading || isRefreshing}
              className="bg-transparent text-sm font-semibold text-slate-900 dark:text-white focus:outline-none cursor-pointer"
            >
              {data?.availableYears && data.availableYears.length > 0 ? (
                data.availableYears.map((yr) => (
                  <option key={yr} value={yr} className="bg-white dark:bg-[#121620] text-slate-900 dark:text-white">
                    {yr} {yr === new Date().getUTCFullYear() ? '(YTD)' : ''}
                  </option>
                ))
              ) : (
                <option value={selectedYear} className="bg-white dark:bg-[#121620] text-slate-900 dark:text-white">
                  {selectedYear}
                </option>
              )}
            </select>
          </div>

          {/* Asset Class Filter */}
          <div className="flex items-center gap-1.5 bg-slate-50 dark:bg-white/[0.04] border border-slate-200 dark:border-white/[0.08] rounded-xl px-3 py-1.5">
            <Layers className="w-3.5 h-3.5 text-slate-400" />
            <select
              value={selectedAssetClass}
              onChange={(e) => setSelectedAssetClass(e.target.value)}
              disabled={isLoading || isRefreshing}
              className="bg-transparent text-xs font-medium text-slate-800 dark:text-slate-200 focus:outline-none cursor-pointer"
            >
              {ASSET_CLASS_FILTERS.map((f) => (
                <option key={f.value} value={f.value} className="bg-white dark:bg-[#121620] text-slate-900 dark:text-white">
                  {f.label}
                </option>
              ))}
            </select>
          </div>

          {/* Refresh Button */}
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            onClick={() => loadData(true)}
            disabled={isLoading || isRefreshing}
            className="text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
            title="Refresh yearly performance"
            aria-label="Refresh yearly performance"
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      {/* Subnav Tabs */}
      <div className="flex items-center gap-2 border-b border-slate-200 dark:border-white/[0.06] pb-3">
        <button
          onClick={() => setActiveTab('categories')}
          className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
            activeTab === 'categories'
              ? 'bg-indigo-50 text-indigo-700 border border-indigo-200 dark:bg-indigo-500/20 dark:text-indigo-300 dark:border-indigo-500/30'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/[0.03]'
          }`}
        >
          Categories ({selectedYear})
        </button>
        <button
          onClick={() => setActiveTab('multiYear')}
          className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
            activeTab === 'multiYear'
              ? 'bg-indigo-50 text-indigo-700 border border-indigo-200 dark:bg-indigo-500/20 dark:text-indigo-300 dark:border-indigo-500/30'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/[0.03]'
          }`}
        >
          Multi-Year Comparison
        </button>
      </div>

      {/* Error state */}
      {errorMsg && (
        <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/20 flex items-center gap-3 text-xs text-rose-700 dark:text-rose-300">
          <AlertTriangle className="w-4 h-4 flex-shrink-0 text-rose-500 dark:text-rose-400" />
          <span>{errorMsg}</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => loadData()}
            className="ml-auto text-rose-700 dark:text-rose-300 hover:text-rose-900 dark:hover:text-white"
          >
            Retry
          </Button>
        </div>
      )}

      {/* Price Availability Warning Notice */}
      {data && !data.summary.allPricesAvailable && (
        <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/20 flex items-start gap-3 text-xs text-amber-800 dark:text-amber-200">
          <AlertTriangle className="w-4 h-4 flex-shrink-0 text-amber-500 dark:text-amber-400 mt-0.5" />
          <div className="space-y-1">
            <div className="font-semibold text-amber-900 dark:text-amber-300">Historical Price Quotes Incomplete</div>
            <div className="text-amber-800/90 dark:text-amber-200/80 leading-relaxed">
              Historical year-end market prices are unavailable for one or more open instruments as of{' '}
              {selectedYear}-12-31. To prevent distorted accounting, unquoted holdings are marked as{' '}
              <span className="font-mono font-semibold">Historical price unavailable</span> and their returns are
              reported as <span className="font-mono font-semibold">N/A</span> rather than substituting today's market
              price.
            </div>
          </div>
        </div>
      )}

      {/* Annual Summary KPI Cards */}
      {data && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5">
          <Card variant="subtle" padding="sm" radius="xl" className="space-y-1">
            <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider flex items-center justify-between">
              <span>Ending Cost Basis</span>
              <DollarSign className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500" />
            </div>
            <div className="text-lg font-bold font-mono text-slate-900 dark:text-white">
              {formatCurrency(data.summary.totalEndingCostBasis || data.summary.totalInvested || '0', currency)}
            </div>
            <div className="text-[10px] text-slate-500 font-mono">Cost basis as of {selectedYear}-end</div>
          </Card>

          <Card variant="subtle" padding="sm" radius="xl" className="space-y-1">
            <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider flex items-center justify-between">
              <span>Year-End Value</span>
              <PieChartIcon className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500" />
            </div>
            <div className="text-lg font-bold font-mono text-slate-900 dark:text-white">
              {data.summary.totalYearEndValue !== null ? (
                formatCurrency(data.summary.totalYearEndValue, currency)
              ) : (
                <span className="text-amber-600 dark:text-amber-400/90 text-sm font-sans font-medium">Price unavailable</span>
              )}
            </div>
            <div className="text-[10px] text-slate-500 font-mono">Historical point-in-time quote</div>
          </Card>

          <Card variant="subtle" padding="sm" radius="xl" className="space-y-1">
            <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider flex items-center justify-between">
              <span>Annual Profit / Loss</span>
              {data.summary.totalProfitLoss && parseFloat(data.summary.totalProfitLoss) >= 0 ? (
                <TrendingUp className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
              ) : (
                <TrendingDown className="w-3.5 h-3.5 text-rose-500 dark:text-rose-400" />
              )}
            </div>
            <div
              className={`text-lg font-bold font-mono ${
                data.summary.totalProfitLoss === null
                  ? 'text-slate-400'
                  : parseFloat(data.summary.totalProfitLoss) >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {data.summary.totalProfitLoss !== null ? (
                `${parseFloat(data.summary.totalProfitLoss) >= 0 ? '+' : ''}${formatCurrency(
                  data.summary.totalProfitLoss,
                  currency
                )}`
              ) : (
                <span className="text-slate-500 text-sm font-mono">N/A</span>
              )}
            </div>
            <div className="text-[10px] text-slate-500 font-mono">Realized + Unrealized + Dividends</div>
          </Card>

          <Card variant="subtle" padding="sm" radius="xl" className="space-y-1">
            <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider flex items-center justify-between">
              <span>Annual Return %</span>
              <Coins className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500" />
            </div>
            <div
              className={`text-lg font-bold font-mono ${
                data.summary.returnPercent === null
                  ? 'text-slate-400'
                  : data.summary.returnPercent >= 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {data.summary.returnPercent !== null ? (
                `${data.summary.returnPercent >= 0 ? '+' : ''}${data.summary.returnPercent}%`
              ) : (
                <span className="text-slate-500 text-sm font-mono">N/A</span>
              )}
            </div>
            <div className="text-[10px] text-slate-500 font-mono">Modified Dietz cash-weighted</div>
          </Card>
        </div>
      )}
      {/* Main Content Area */}
      {isLoading && !data ? (
        <div className="py-12 text-center text-slate-500 dark:text-slate-400 text-sm flex flex-col items-center justify-center gap-3">
          <RefreshCw className="w-6 h-6 animate-spin text-indigo-600 dark:text-indigo-400" />
          <span>Computing historical point-in-time performance...</span>
        </div>
      ) : activeTab === 'categories' ? (
        /* TAB 1: CATEGORY PERFORMANCE TABLE */
        <div className="space-y-3">
          {data && data.categories.length === 0 ? (
            <EmptyState
              title="No investment activity in this period"
              description={`No holdings or transactions found for year ${selectedYear} matching the current filters.`}
              icon={Calendar}
            />
          ) : (
            <div className="border border-slate-200/80 dark:border-white/[0.08] rounded-[4px] overflow-hidden bg-white dark:bg-[#0F1118]">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200/80 dark:border-white/[0.08] bg-[#F9FAFC] dark:bg-black/30 text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                      <th className="py-3.5 px-4">Asset Class & Category</th>
                      <th className="py-3.5 px-4 text-right">Ending Cost Basis</th>
                      <th className="py-3.5 px-4 text-right">Year-End Value</th>
                      <th className="py-3.5 px-4 text-right">Profit / Loss</th>
                      <th className="py-3.5 px-4 text-right">Return %</th>
                      <th className="py-3.5 px-4 text-center">Status</th>
                      <th className="py-3.5 px-4 text-center w-12">Details</th>
                    </tr>
                  </thead>
                  <tbody className="bg-white dark:bg-[#0F1118] divide-y divide-slate-100 dark:divide-white/[0.05]">
                    {data?.categories.map((cat: YearlyCategoryPerformance) => {
                      const rowKey = `${cat.assetClass}___${cat.category}`;
                      const isExpanded = !!expandedRows[rowKey];
                      const pnlNum = cat.profitLoss !== null ? parseFloat(cat.profitLoss) : null;

                      return (
                        <React.Fragment key={rowKey}>
                          <tr
                            onClick={() => toggleRow(rowKey)}
                            className="hover:bg-[#F9FAFC] dark:hover:bg-white/[0.03] transition-colors cursor-pointer group"
                          >
                            <td className="py-3.5 px-4">
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  className="inline-flex items-center justify-center w-6 h-6 rounded text-slate-400 group-hover:text-slate-700 dark:group-hover:text-white transition-colors"
                                  aria-label={isExpanded ? `Collapse ${cat.category} details` : `Expand ${cat.category} details`}
                                  title={isExpanded ? 'Collapse details' : 'Expand details'}
                                >
                                  {isExpanded ? (
                                    <ChevronDown className="w-3.5 h-3.5" />
                                  ) : (
                                    <ChevronRight className="w-3.5 h-3.5" />
                                  )}
                                </button>
                                <div>
                                  <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                                    <span>{cat.category}</span>
                                    {getAssetClassBadge(cat.assetClass)}
                                  </div>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono mt-0.5">
                                    {cat.instrumentsCount} instrument{cat.instrumentsCount !== 1 ? 's' : ''}
                                  </div>
                                </div>
                              </div>
                            </td>

                            <td className="py-3.5 px-4 text-right font-mono font-medium text-slate-700 dark:text-slate-200">
                              {formatCurrency(cat.investedAmount, currency)}
                            </td>

                            <td className="py-3.5 px-4 text-right font-mono font-medium text-slate-900 dark:text-white">
                              {cat.yearEndValue !== null ? (
                                formatCurrency(cat.yearEndValue, currency)
                              ) : (
                                <span className="text-amber-600 dark:text-amber-400 text-[11px] font-sans">Price unavailable</span>
                              )}
                            </td>

                            <td
                              className={`py-3.5 px-4 text-right font-mono font-semibold ${
                                pnlNum === null
                                  ? 'text-slate-400'
                                  : pnlNum >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {pnlNum !== null
                                ? `${pnlNum >= 0 ? '+' : ''}${formatCurrency(cat.profitLoss!, currency)}`
                                : 'N/A'}
                            </td>

                            <td
                              className={`py-3.5 px-4 text-right font-mono font-bold ${
                                cat.returnPercent === null
                                  ? 'text-slate-400'
                                  : cat.returnPercent >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {cat.returnPercent !== null ? (
                                <div className="inline-flex items-center gap-1">
                                  <span>
                                    {cat.returnPercent >= 0 ? '+' : ''}
                                    {cat.returnPercent}%
                                  </span>
                                  <span className="text-[9px] text-slate-500 font-normal">
                                    ({cat.returnMethod === 'MODIFIED_DIETZ' ? 'MD' : 'S'})
                                  </span>
                                </div>
                              ) : (
                                'N/A'
                              )}
                            </td>

                            <td className="py-3.5 px-4 text-center">
                              {cat.historicalPriceAvailable ? (
                                <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium bg-emerald-100 text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-500/20">
                                  Valued
                                </span>
                              ) : (
                                <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium bg-amber-100 text-amber-800 dark:bg-amber-500/10 dark:text-amber-300 border border-amber-300 dark:border-amber-500/20">
                                  Price Missing
                                </span>
                              )}
                            </td>

                            <td className="py-3.5 px-4 text-center">
                              <span className="text-[11px] text-slate-500 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 font-medium">
                                {isExpanded ? 'Hide' : 'View'}
                              </span>
                            </td>
                          </tr>

                          {/* Expanded Instruments Drilldown */}
                          {isExpanded && (
                            <tr className="bg-slate-50/50 dark:bg-white/[0.015]">
                              <td colSpan={7} className="p-4 pl-12 border-t border-b border-slate-200 dark:border-white/[0.04]">
                                <div className="space-y-2.5">
                                  <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider flex items-center gap-2">
                                    <Info className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                                    <span>Holdings breakdown for {cat.category} ({selectedYear})</span>
                                  </div>

                                  <div className="border border-slate-200 dark:border-white/[0.06] rounded-lg overflow-x-auto bg-white dark:bg-black/30">
                                    <table className="w-full min-w-[680px] text-left text-xs">
                                      <thead>
                                        <tr className="border-b border-slate-200 dark:border-white/[0.06] bg-slate-50 dark:bg-white/[0.02] text-[10px] font-semibold text-slate-500 dark:text-slate-400 uppercase">
                                          <th className="py-2 px-3">Instrument</th>
                                          <th className="py-2 px-3">Type</th>
                                          <th className="py-2 px-3 text-right">Holding Qty</th>
                                          <th className="py-2 px-3 text-right">Cost Basis</th>
                                          <th className="py-2 px-3 text-right">Year-End Price</th>
                                          <th className="py-2 px-3 text-right">Year-End Value</th>
                                          <th className="py-2 px-3 text-center">Price Status</th>
                                        </tr>
                                      </thead>
                                      <tbody className="divide-y divide-slate-200 dark:divide-white/[0.04]">
                                        {cat.instruments.map((inst) => (
                                          <tr key={inst.id} className="hover:bg-slate-50 dark:hover:bg-white/[0.02]">
                                            <td className="py-2.5 px-3">
                                              <div className="font-semibold text-slate-900 dark:text-white">{inst.name}</div>
                                              {inst.symbol && (
                                                <div className="text-[10px] text-slate-500 dark:text-slate-400 font-mono">
                                                  {inst.symbol}
                                                </div>
                                              )}
                                            </td>
                                            <td className="py-2.5 px-3 text-slate-500 dark:text-slate-400 text-[11px]">
                                              {inst.instrumentType}
                                            </td>
                                            <td className="py-2.5 px-3 text-right font-mono text-slate-700 dark:text-slate-200">
                                              {inst.quantity}
                                            </td>
                                            <td className="py-2.5 px-3 text-right font-mono text-slate-700 dark:text-slate-300">
                                              {formatCurrency(inst.costBasis, currency)}
                                            </td>
                                            <td className="py-2.5 px-3 text-right font-mono text-slate-700 dark:text-slate-300">
                                              {inst.yearEndPrice !== null ? (
                                                formatCurrency(inst.yearEndPrice, currency)
                                              ) : (
                                                <span className="text-amber-600 dark:text-amber-400 text-[10px]">None</span>
                                              )}
                                            </td>
                                            <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-900 dark:text-white">
                                              {inst.yearEndValue !== null ? (
                                                formatCurrency(inst.yearEndValue, currency)
                                              ) : (
                                                <span className="text-amber-600 dark:text-amber-400 text-[10px] font-sans">
                                                  Unavailable
                                                </span>
                                              )}
                                            </td>
                                            <td className="py-2.5 px-3 text-center">
                                              {inst.priceAvailable ? (
                                                <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-medium">Available</span>
                                              ) : (
                                                <span className="text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                                                  Historical price unavailable
                                                </span>
                                              )}
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      ) : (
        /* TAB 2: MULTI-YEAR COMPARISON */
        <div className="space-y-5">
          {data?.multiYearComparison && data.multiYearComparison.length > 0 ? (
            <div className="space-y-4">
              {/* Multi-Year Chart */}
              <div className="space-y-2">
                <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-2">
                  <TrendingUp className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                  <span>Annual Ending Cost Basis vs Year-End Value</span>
                </h4>
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={data.multiYearComparison.map((item) => ({
                        year: item.year.toString(),
                        invested: parseFloat(item.totalEndingCostBasis || item.totalInvested || '0'),
                        value: item.totalYearEndValue ? parseFloat(item.totalYearEndValue) : 0,
                        returnPct: item.returnPercent,
                      }))}
                      margin={{ top: 10, right: 10, left: 0, bottom: 0 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke={isDark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.08)'} vertical={false} />
                      <XAxis dataKey="year" stroke={isDark ? '#64748b' : '#94A3B8'} fontSize={11} tickLine={false} axisLine={false} />
                      <YAxis
                        stroke={isDark ? '#64748b' : '#94A3B8'}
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
                                <div className="font-semibold text-slate-800 dark:text-slate-300 mb-1.5">{label}</div>
                                <div className="space-y-1">
                                  <div className="text-slate-600 dark:text-slate-300">
                                    Ending Cost Basis: {formatCurrency(pt.invested, currency)}
                                  </div>
                                  <div className="text-indigo-600 dark:text-indigo-400 font-semibold">
                                    Year-End Value: {formatCurrency(pt.value, currency)}
                                  </div>
                                  {pt.returnPct !== null && (
                                    <div
                                      className={`pt-1 mt-1 border-t border-slate-200 dark:border-white/[0.08] font-bold ${
                                        pt.returnPct >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                                      }`}
                                    >
                                      Return: {pt.returnPct >= 0 ? '+' : ''}
                                      {pt.returnPct}%
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          }
                          return null;
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: '11px', paddingTop: '8px' }} />
                      <Bar dataKey="invested" fill="#64748b" radius={[4, 4, 0, 0]} name="Ending Cost Basis" />
                      <Bar dataKey="value" fill="#6366F1" radius={[4, 4, 0, 0]} name="Year-End Value" />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {/* Multi-Year Table */}
              <div className="border border-slate-200/80 dark:border-white/[0.08] rounded-[4px] overflow-hidden bg-white dark:bg-[#0F1118]">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[660px] text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200/80 dark:border-white/[0.08] bg-[#F9FAFC] dark:bg-black/30 text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                        <th className="py-3.5 px-4">Year</th>
                        <th className="py-3.5 px-4 text-right">Ending Cost Basis</th>
                        <th className="py-3.5 px-4 text-right">Year-End Value</th>
                        <th className="py-3.5 px-4 text-right">Profit / Loss</th>
                        <th className="py-3.5 px-4 text-right">Annual Return</th>
                        <th className="py-3.5 px-4 text-center">Action</th>
                      </tr>
                    </thead>
                    <tbody className="bg-white dark:bg-[#0F1118] divide-y divide-slate-100 dark:divide-white/[0.05]">
                      {data.multiYearComparison.map((item: MultiYearComparisonItem) => {
                        const pnlNum = item.totalProfitLoss !== null ? parseFloat(item.totalProfitLoss) : null;
                        const isCurrentSelected = item.year === selectedYear;

                        return (
                          <tr
                            key={item.year}
                            className={`hover:bg-[#F9FAFC] dark:hover:bg-white/[0.03] transition-colors ${
                              isCurrentSelected ? 'bg-[#ECE9FE]/40 dark:bg-indigo-500/10' : ''
                            }`}
                          >
                            <td className="py-3.5 px-4 font-semibold text-slate-900 dark:text-white">
                              <div className="flex items-center gap-2">
                                <span>{item.year}</span>
                                {item.year === new Date().getUTCFullYear() && (
                                  <Badge variant="slate">YTD</Badge>
                                )}
                                {isCurrentSelected && <Badge variant="indigo">Selected</Badge>}
                              </div>
                            </td>

                            <td className="py-3.5 px-4 text-right font-mono text-slate-700 dark:text-slate-200">
                              {formatCurrency(item.totalEndingCostBasis || item.totalInvested, currency)}
                            </td>

                            <td className="py-3.5 px-4 text-right font-mono text-slate-900 dark:text-white">
                              {item.totalYearEndValue !== null ? (
                                formatCurrency(item.totalYearEndValue, currency)
                              ) : (
                                <span className="text-amber-600 dark:text-amber-400 text-[11px]">Price unavailable</span>
                              )}
                            </td>

                            <td
                              className={`py-3.5 px-4 text-right font-mono font-semibold ${
                                pnlNum === null
                                  ? 'text-slate-400'
                                  : pnlNum >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {pnlNum !== null
                                ? `${pnlNum >= 0 ? '+' : ''}${formatCurrency(item.totalProfitLoss!, currency)}`
                                : 'N/A'}
                            </td>

                            <td
                              className={`py-3.5 px-4 text-right font-mono font-bold ${
                                item.returnPercent === null
                                  ? 'text-slate-400'
                                  : item.returnPercent >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {item.returnPercent !== null ? (
                                `${item.returnPercent >= 0 ? '+' : ''}${item.returnPercent}%`
                              ) : (
                                'N/A'
                              )}
                            </td>

                            <td className="py-3.5 px-4 text-center">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  setSelectedYear(item.year);
                                  setActiveTab('categories');
                                }}
                                className="text-xs text-indigo-600 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-white"
                              >
                                View Breakdown
                              </Button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          ) : (
            <EmptyState
              title="No multi-year history"
              description="Historical yearly comparison will populate once transactions are recorded across calendar years."
              icon={Calendar}
            />
          )}
        </div>
      )}
    </Card>
  );
};

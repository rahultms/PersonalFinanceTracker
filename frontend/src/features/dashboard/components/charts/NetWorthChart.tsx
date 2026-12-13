import React, { useState, useEffect } from 'react';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from 'recharts';
import { api } from '../../../../services/api.ts';
import { NetWorthTrendData, AssetAllocationResponse, LiabilityBreakdownResponse } from '../../../../types/index.ts';
import { formatCurrency } from '../../../../utils/formatters.ts';
import { TrendingUp, TrendingDown, RefreshCw, PieChart as PieChartIcon, LineChart as LineChartIcon } from 'lucide-react';
import { useTheme } from '../../../../context/ThemeContext.tsx';
import { Card } from '../../../../components/common/Card.tsx';

interface NetWorthChartProps {
  currency: string;
}

export const NetWorthChart: React.FC<NetWorthChartProps> = ({ currency }) => {
  const { isDark } = useTheme();
  const [activeTab, setActiveTab] = useState<'TREND' | 'ALLOCATION'>('TREND');
  const [period, setPeriod] = useState<'6M' | '1Y'>('6M');
  const [trendData, setTrendData] = useState<NetWorthTrendData | null>(null);
  const [assetAllocation, setAssetAllocation] = useState<AssetAllocationResponse | null>(null);
  const [liabilityBreakdown, setLiabilityBreakdown] = useState<LiabilityBreakdownResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const fetchTrend = async (selectedPeriod: '6M' | '1Y') => {
    setIsLoading(true);
    setError(null);
    try {
      const [trendRes, allocRes, liaRes] = await Promise.all([
        api.netWorth.getTrend(selectedPeriod),
        api.netWorth.getAssetAllocation(),
        api.netWorth.getLiabilityBreakdown(),
      ]);
      setTrendData(trendRes);
      setAssetAllocation(allocRes);
      setLiabilityBreakdown(liaRes);
    } catch (err: any) {
      console.error('Error loading net worth data:', err);
      setError(err.message || 'Failed to load net worth details');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchTrend(period);
  }, [period]);

  const CustomTooltip = ({ active, payload, label }: any) => {
    if (active && payload && payload.length) {
      const point = payload[0].payload;
      return (
        <div className="surface-tooltip backdrop-blur-md p-3.5 rounded-[4px] text-left min-w-[190px]">
          <p className="text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1.5">{point.fullDate || label}</p>
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-slate-500 dark:text-slate-400">Net Worth</span>
              <span className="text-xs font-bold font-mono text-emerald-600 dark:text-emerald-400">
                {formatCurrency(point.netWorth, currency)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-slate-500 dark:text-slate-400">Total Assets</span>
              <span className="text-xs font-mono text-slate-800 dark:text-slate-200">
                {formatCurrency(point.assets, currency)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-slate-500 dark:text-slate-400">Liabilities</span>
              <span className="text-xs font-mono text-rose-600 dark:text-rose-400">
                {formatCurrency(point.liabilities, currency)}
              </span>
            </div>
          </div>
        </div>
      );
    }
    return null;
  };

  return (
    <Card variant="default" padding="none" radius="3xl" className="p-5 sm:p-6 relative overflow-hidden text-left">
      {/* Header with Title & Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white tracking-tight">Net Worth Velocity & Allocation</h3>
            {trendData && activeTab === 'TREND' && (
              <span
                className={`inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-[4px] ${
                  trendData.isPositive
                    ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20'
                    : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20'
                }`}
              >
                {trendData.isPositive ? (
                  <TrendingUp className="w-3 h-3" />
                ) : (
                  <TrendingDown className="w-3 h-3" />
                )}
                {trendData.percentageChange > 0 ? `+${trendData.percentageChange}%` : `${trendData.percentageChange}%`}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {activeTab === 'TREND'
              ? 'Point-in-time comprehensive equity trajectory'
              : 'Asset allocation & debt liability composition'}
          </p>
        </div>

        {/* Action Controls */}
        <div className="flex items-center gap-2 self-start sm:self-auto">
          <div className="flex items-center gap-1 bg-slate-100 dark:bg-[#07080D]/80 p-1 rounded-[4px] border border-slate-200 dark:border-white/[0.08]">
            <button
              onClick={() => setActiveTab('TREND')}
              className={`px-2.5 py-1 text-xs font-medium rounded-[4px] transition-all flex items-center gap-1.5 min-h-[36px] sm:min-h-[28px] cursor-pointer ${
                activeTab === 'TREND'
                  ? 'bg-[#5B3BFF] text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <LineChartIcon className="w-3.5 h-3.5" />
              <span>Trajectory</span>
            </button>
            <button
              onClick={() => setActiveTab('ALLOCATION')}
              className={`px-2.5 py-1 text-xs font-medium rounded-[4px] transition-all flex items-center gap-1.5 min-h-[36px] sm:min-h-[28px] cursor-pointer ${
                activeTab === 'ALLOCATION'
                  ? 'bg-[#5B3BFF] text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <PieChartIcon className="w-3.5 h-3.5" />
              <span>Composition</span>
            </button>
          </div>

          {activeTab === 'TREND' && (
            <div className="flex items-center gap-1 bg-slate-100 dark:bg-[#07080D]/80 p-1 rounded-[4px] border border-slate-200 dark:border-white/[0.08]">
              <button
                onClick={() => setPeriod('6M')}
                className={`px-2.5 py-1 text-xs font-medium rounded-[4px] transition-all min-h-[36px] sm:min-h-[28px] cursor-pointer ${
                  period === '6M'
                    ? 'bg-white dark:bg-[#181B26] text-slate-900 dark:text-white border border-slate-200 dark:border-white/[0.1] shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                6M
              </button>
              <button
                onClick={() => setPeriod('1Y')}
                className={`px-2.5 py-1 text-xs font-medium rounded-[4px] transition-all min-h-[36px] sm:min-h-[28px] cursor-pointer ${
                  period === '1Y'
                    ? 'bg-white dark:bg-[#181B26] text-slate-900 dark:text-white border border-slate-200 dark:border-white/[0.1] shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                1Y
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Content Body */}
      {isLoading ? (
        <div className="h-64 flex items-center justify-center animate-pulse bg-slate-100 dark:bg-[#07080D]/40 rounded-[4px]">
          <RefreshCw className="w-6 h-6 text-slate-400 dark:text-slate-600 animate-spin" />
        </div>
      ) : error ? (
        <div className="h-64 flex flex-col items-center justify-center p-4 text-center">
          <p className="text-xs text-rose-500 dark:text-rose-400 mb-2">{error}</p>
          <button
            onClick={() => fetchTrend(period)}
            className="text-xs text-violet-600 dark:text-violet-400 hover:underline"
          >
            Retry
          </button>
        </div>
      ) : activeTab === 'TREND' ? (
        <div className="h-64 sm:h-72 w-full">
          {trendData && trendData.hasSufficientHistory !== false && trendData.history.length >= 2 ? (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={trendData.history} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                <defs>
                  <linearGradient id="netWorthGradient" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#5B3BFF" stopOpacity={0.32} />
                    <stop offset="95%" stopColor="#5B3BFF" stopOpacity={0.0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke={isDark ? '#262A3B' : '#E2E8F0'} strokeDasharray="3 3" opacity={isDark ? 0.35 : 0.8} vertical={false} />
                <XAxis
                  dataKey="month"
                  stroke={isDark ? '#64748B' : '#94A3B8'}
                  fontSize={11}
                  tickLine={false}
                  axisLine={{ stroke: isDark ? '#262A3B' : '#E2E8F0', opacity: 0.8 }}
                />
                <YAxis
                  stroke={isDark ? '#64748B' : '#94A3B8'}
                  fontSize={10}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(val) => {
                    if (Math.abs(val) >= 10000000) return `${(val / 10000000).toFixed(1)}Cr`;
                    if (Math.abs(val) >= 100000) return `${(val / 100000).toFixed(1)}L`;
                    if (Math.abs(val) >= 1000) return `${(val / 1000).toFixed(0)}k`;
                    return String(val);
                  }}
                />
                <Tooltip content={<CustomTooltip />} />
                <Area
                  type="monotone"
                  dataKey="netWorth"
                  stroke="#5B3BFF"
                  strokeWidth={2.5}
                  fillOpacity={1}
                  fill="url(#netWorthGradient)"
                />
              </AreaChart>
            </ResponsiveContainer>
          ) : (
            <div className="h-full flex flex-col items-center justify-center border border-dashed border-slate-200 dark:border-white/[0.08] rounded-[4px] p-6 text-center bg-slate-50 dark:bg-[#07080D]/40">
              <div className="w-10 h-10 rounded-[4px] bg-violet-500/10 border border-violet-500/20 flex items-center justify-center mb-3">
                <LineChartIcon className="w-5 h-5 text-violet-600 dark:text-violet-400" />
              </div>
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-200 mb-1">Insufficient History</p>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm">
                Net worth trajectory is calculated purely from recorded daily snapshots. As daily snapshots accumulate over time, your true equity velocity curve will appear here.
              </p>
            </div>
          )}
        </div>
      ) : (
        /* Allocation Tab */
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2">
          {/* Asset Allocation */}
          <Card variant="subtle" padding="sm" radius="2xl">
            <div className="flex items-center justify-between mb-3">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-300">
                Asset Allocation
              </h4>
              <span className="text-xs font-bold font-mono text-emerald-600 dark:text-emerald-400">
                {formatCurrency(assetAllocation?.totalValue || '0', currency)}
              </span>
            </div>
            <div className="space-y-2.5">
              {(assetAllocation?.allocations || []).map((item) => (
                <div key={item.assetType} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <div className="flex items-center gap-2">
                      <span
                        className="w-2.5 h-2.5 rounded-full"
                        style={{ backgroundColor: item.color }}
                      />
                      <span className="text-slate-700 dark:text-slate-300">{item.label}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-slate-800 dark:text-slate-200">
                        {formatCurrency(item.value, currency)}
                      </span>
                      <span className="text-slate-500 w-10 text-right">{item.percentage}%</span>
                    </div>
                  </div>
                  <div className="w-full h-1.5 bg-slate-200 dark:bg-[#181B26] rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{ width: `${item.percentage}%`, backgroundColor: item.color }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </Card>

          {/* Liability Breakdown */}
          <Card variant="subtle" padding="sm" radius="2xl">
            <div className="flex items-center justify-between mb-3">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-300">
                Liability Composition
              </h4>
              <span className="text-xs font-bold font-mono text-rose-600 dark:text-rose-400">
                {formatCurrency(liabilityBreakdown?.totalOutstanding || '0', currency)}
              </span>
            </div>
            <div className="space-y-2.5">
              {liabilityBreakdown?.breakdown && liabilityBreakdown.breakdown.length > 0 ? (
                liabilityBreakdown.breakdown.map((item) => (
                  <div key={item.type} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2">
                        <span
                          className="w-2.5 h-2.5 rounded-full"
                          style={{ backgroundColor: item.color }}
                        />
                        <span className="text-slate-700 dark:text-slate-300">{item.label}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-slate-800 dark:text-slate-200">
                          {formatCurrency(item.outstandingAmount, currency)}
                        </span>
                        <span className="text-slate-500 w-10 text-right">{item.percentage}%</span>
                      </div>
                    </div>
                    <div className="w-full h-1.5 bg-slate-200 dark:bg-[#181B26] rounded-full overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{ width: `${item.percentage}%`, backgroundColor: item.color }}
                      />
                    </div>
                  </div>
                ))
              ) : (
                <p className="text-xs text-slate-500 py-4 text-center">No liabilities recorded</p>
              )}
            </div>
          </Card>
        </div>
      )}
    </Card>
  );
};

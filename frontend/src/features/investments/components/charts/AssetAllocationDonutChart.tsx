import React, { useState } from 'react';
import {
  PieChart,
  Pie,
  Cell,
  Tooltip as RechartsTooltip,
  ResponsiveContainer,
} from 'recharts';
import { PortfolioAllocationResponse, InstrumentAllocationItem } from '../../../../types/index.ts';
import { formatCurrency } from '../../../../utils/formatters.ts';
import { PieChart as PieChartIcon, RefreshCw, AlertCircle } from 'lucide-react';
import { Button } from '../../../../components/common/Button.tsx';
import { Card } from '../../../../components/common/Card.tsx';
import { useTheme } from '../../../../context/ThemeContext.tsx';

interface AssetAllocationDonutChartProps {
  allocation: PortfolioAllocationResponse | null;
  isLoading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  currency?: string;
}

const FALLBACK_COLORS = [
  '#8B5CF6', // Violet
  '#06B6D4', // Cyan
  '#10B981', // Emerald
  '#F59E0B', // Amber
  '#EC4899', // Pink
  '#6366F1', // Indigo
  '#F43F5E', // Rose
  '#64748B', // Slate
];

export const AssetAllocationDonutChart: React.FC<AssetAllocationDonutChartProps> = ({
  allocation,
  isLoading = false,
  error = null,
  onRetry,
  currency = 'INR',
}) => {
  const { isDark } = useTheme();
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const totalValue = allocation ? parseFloat(allocation.currentValue || '0') : 0;
  const items = allocation?.allocations || [];
  const hasData = items.length > 0 && totalValue > 0;

  const CustomChartTooltip = ({ active, payload }: any) => {
    if (active && payload && payload.length) {
      const item = payload[0].payload as InstrumentAllocationItem;
      return (
        <div className="surface-tooltip backdrop-blur-md p-3 rounded-xl text-left min-w-[160px]">
          <div className="flex items-center gap-1.5 mb-1.5">
            <span
              className="w-2.5 h-2.5 rounded-full shrink-0"
              style={{ backgroundColor: item.color || '#8B5CF6' }}
            />
            <span className="text-xs font-semibold text-slate-900 dark:text-white tracking-tight">{item.label}</span>
          </div>
          <div className="text-sm font-bold font-mono text-slate-900 dark:text-slate-100">
            {formatCurrency(item.currentValue, currency)}
          </div>
          <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-1 flex items-center justify-between gap-3">
            <span>Allocation</span>
            <span className="font-mono text-slate-800 dark:text-slate-300 font-semibold">{item.percentage.toFixed(1)}%</span>
          </div>
          <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 flex items-center justify-between gap-3">
            <span>Holdings</span>
            <span className="font-mono text-slate-700 dark:text-slate-300">{item.count} position{item.count !== 1 ? 's' : ''}</span>
          </div>
        </div>
      );
    }
    return null;
  };

  return (
    <Card variant="default" padding="none" radius="2xl" className="p-5 sm:p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
            <PieChartIcon className="w-4 h-4 text-violet-600 dark:text-violet-400" />
            Asset Allocation Distribution
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Diversification across equities, mutual funds, gold, and fixed deposits.
          </p>
        </div>
        {hasData && (
          <span className="text-xs font-mono text-slate-600 dark:text-slate-300 font-medium self-start sm:self-auto">
            100% Reconciled Real Assets
          </span>
        )}
      </div>

      {/* Body: Loading, Error, Empty, or Chart */}
      {isLoading ? (
        <div className="h-64 flex flex-col items-center justify-center bg-slate-100/60 dark:bg-white/[0.02] rounded-xl text-slate-500 dark:text-slate-400 animate-pulse">
          <RefreshCw className="w-6 h-6 animate-spin text-violet-600 dark:text-violet-400 mb-2" />
          <p className="text-xs">Calculating allocation distribution...</p>
        </div>
      ) : error ? (
        <Card variant="error" padding="none" radius="xl" className="h-56 flex flex-col items-center justify-center p-6 text-center space-y-2">
          <AlertCircle className="w-6 h-6 text-rose-600 dark:text-rose-400" />
          <p className="text-xs text-rose-700 dark:text-rose-300">{error}</p>
          {onRetry && (
            <Button onClick={onRetry} size="sm" variant="outline" className="mt-2 text-xs">
              Retry
            </Button>
          )}
        </Card>
      ) : !hasData ? (
        <div className="h-56 flex flex-col items-center justify-center p-6 bg-slate-50 dark:bg-white/[0.01] border border-slate-200 dark:border-white/[0.04] rounded-xl text-center">
          <PieChartIcon className="w-8 h-8 text-slate-400 dark:text-slate-600 mb-2" />
          <p className="text-sm font-medium text-slate-700 dark:text-slate-300">No investment allocation yet</p>
          <p className="text-xs text-slate-500 mt-1 max-w-sm">
            Record holdings or trade transactions to view your real-time asset class distribution.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
          {/* Donut Chart with Center Total */}
          <div className="lg:col-span-5 relative h-64 flex items-center justify-center">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <RechartsTooltip content={<CustomChartTooltip />} />
                <Pie
                  data={items}
                  dataKey="currentValue"
                  nameKey="label"
                  cx="50%"
                  cy="50%"
                  innerRadius={65}
                  outerRadius={95}
                  paddingAngle={3}
                  stroke={isDark ? '#0F1118' : '#FFFFFF'}
                  strokeWidth={2}
                  onMouseEnter={(_, index) => setActiveIndex(index)}
                  onMouseLeave={() => setActiveIndex(null)}
                >
                  {items.map((entry, index) => (
                    <Cell
                      key={`cell-${entry.instrumentType || index}`}
                      fill={entry.color || FALLBACK_COLORS[index % FALLBACK_COLORS.length]}
                      opacity={activeIndex === null || activeIndex === index ? 1 : 0.6}
                      className="transition-opacity duration-200 cursor-pointer"
                    />
                  ))}
                </Pie>
              </PieChart>
            </ResponsiveContainer>

            {/* Clean Center Label */}
            <div
              className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none select-none text-center px-4"
              aria-hidden="true"
            >
              <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Total Portfolio
              </span>
              <span className="text-base sm:text-lg font-bold font-mono text-slate-900 dark:text-white tracking-tight mt-0.5">
                {formatCurrency(totalValue, currency)}
              </span>
            </div>
          </div>

          {/* Compact Legend & Allocation Details */}
          <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {items.map((item, index) => {
              const isItemActive = activeIndex === index;
              return (
                <div
                  key={item.instrumentType || index}
                  onMouseEnter={() => setActiveIndex(index)}
                  onMouseLeave={() => setActiveIndex(null)}
                  className={`p-3 rounded-xl border transition-all duration-150 flex items-center justify-between ${
                    isItemActive
                      ? 'bg-slate-100 border-slate-300 dark:bg-white/[0.06] dark:border-white/[0.15] shadow-sm'
                      : 'bg-slate-50 border-slate-200 hover:bg-slate-100/80 dark:bg-white/[0.02] dark:border-white/[0.05] dark:hover:bg-white/[0.04]'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className="w-3 h-3 rounded-full shrink-0"
                      style={{ backgroundColor: item.color || FALLBACK_COLORS[index % FALLBACK_COLORS.length] }}
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-slate-800 dark:text-slate-200 truncate">{item.label}</div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400 font-mono">
                        {item.count} position{item.count !== 1 ? 's' : ''}
                      </div>
                    </div>
                  </div>
                  <div className="text-right shrink-0 pl-2">
                    <div className="text-xs font-semibold font-mono text-slate-900 dark:text-slate-100">
                      {formatCurrency(item.currentValue, currency)}
                    </div>
                    <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 font-medium">
                      {item.percentage.toFixed(1)}%
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </Card>
  );
};

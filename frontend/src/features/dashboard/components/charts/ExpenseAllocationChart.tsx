import React, { useState, useEffect } from 'react';
import {
  PieChart,
  Pie,
  Cell,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import { api } from '../../../../services/api.ts';
import { ExpenseAllocationData } from '../../../../types/index.ts';
import { formatCurrency } from '../../../../utils/formatters.ts';
import { RefreshCw, PieChart as PieChartIcon } from 'lucide-react';
import { useTheme } from '../../../../context/ThemeContext.tsx';
import { Card } from '../../../../components/common/Card.tsx';

interface ExpenseAllocationChartProps {
  currency: string;
}

const DEFAULT_COLORS = [
  '#8B5CF6', // Violet
  '#06B6D4', // Cyan
  '#10B981', // Emerald
  '#F43F5E', // Rose
  '#F59E0B', // Amber
  '#6366F1', // Indigo
  '#EC4899', // Pink
  '#64748B', // Slate
];

export const ExpenseAllocationChart: React.FC<ExpenseAllocationChartProps> = ({ currency }) => {
  const { isDark } = useTheme();
  const [period, setPeriod] = useState<'current_month' | 'last_30_days' | 'all_time'>('current_month');
  const [data, setData] = useState<ExpenseAllocationData | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const fetchAllocation = async (selectedPeriod: 'current_month' | 'last_30_days' | 'all_time') => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.dashboard.getExpenseAllocation(selectedPeriod);
      setData(res);
    } catch (err: any) {
      console.error('Error loading expense allocation:', err);
      setError(err.message || 'Failed to load expense allocation');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchAllocation(period);
  }, [period]);

  const CustomTooltip = ({ active, payload }: any) => {
    if (active && payload && payload.length) {
      const cat = payload[0].payload;
      return (
        <div className="surface-tooltip backdrop-blur-md p-3 rounded-[4px] text-left min-w-[160px]">
          <p className="text-xs font-semibold text-slate-900 dark:text-white mb-1 flex items-center gap-1.5">
            <span
              className="w-2.5 h-2.5 rounded-full"
              style={{ backgroundColor: cat.categoryColor || '#8B5CF6' }}
            />
            {cat.categoryName}
          </p>
          <p className="text-xs font-mono font-bold text-slate-800 dark:text-slate-200">
            {formatCurrency(cat.amount, currency)}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{cat.percentage}% of total spend</p>
        </div>
      );
    }
    return null;
  };

  const hasData = data && data.categories.length > 0 && parseFloat(data.totalExpense) > 0;

  return (
    <Card variant="default" padding="none" radius="3xl" className="p-5 sm:p-6 relative overflow-hidden text-left">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <h3 className="text-base font-semibold text-slate-900 dark:text-white tracking-tight">
            Expense Allocation
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Categorical capital distribution</p>
        </div>

        {/* Period Selector Tabs */}
        <div className="flex items-center gap-1 bg-slate-100 dark:bg-[#07080D]/80 p-1 rounded-[4px] border border-slate-200 dark:border-white/[0.08] self-start sm:self-auto">
          <button
            onClick={() => setPeriod('current_month')}
            className={`px-2.5 py-1 text-xs font-medium rounded-[4px] transition-all min-h-[36px] sm:min-h-[28px] cursor-pointer ${
              period === 'current_month'
                ? 'bg-[#5B3BFF] text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            This Month
          </button>
          <button
            onClick={() => setPeriod('last_30_days')}
            className={`px-2.5 py-1 text-xs font-medium rounded-[4px] transition-all min-h-[36px] sm:min-h-[28px] cursor-pointer ${
              period === 'last_30_days'
                ? 'bg-[#5B3BFF] text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            30 Days
          </button>
          <button
            onClick={() => setPeriod('all_time')}
            className={`px-2.5 py-1 text-xs font-medium rounded-[4px] transition-all min-h-[36px] sm:min-h-[28px] cursor-pointer ${
              period === 'all_time'
                ? 'bg-[#5B3BFF] text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            All
          </button>
        </div>
      </div>

      <div className="min-h-[260px]">
        {isLoading ? (
          <div className="h-64 flex items-center justify-center animate-pulse bg-slate-100 dark:bg-[#07080D]/40 rounded-[4px]">
            <RefreshCw className="w-6 h-6 text-slate-400 dark:text-slate-600 animate-spin" />
          </div>
        ) : error ? (
          <div className="h-64 flex flex-col items-center justify-center p-4 text-center">
            <p className="text-xs text-rose-500 dark:text-rose-400 mb-2">{error}</p>
            <button
              onClick={() => fetchAllocation(period)}
              className="text-xs text-violet-600 dark:text-violet-400 hover:underline"
            >
              Retry
            </button>
          </div>
        ) : hasData ? (
          <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-center">
            {/* Donut Chart with Center Total */}
            <div className="md:col-span-5 relative h-56 flex items-center justify-center">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Tooltip content={<CustomTooltip />} />
                  <Pie
                    data={data.categories}
                    dataKey="amount"
                    nameKey="categoryName"
                    cx="50%"
                    cy="50%"
                    innerRadius={55}
                    outerRadius={80}
                    paddingAngle={3}
                    stroke={isDark ? '#07080D' : '#FFFFFF'}
                    strokeWidth={2}
                  >
                    {data.categories.map((entry, index) => (
                      <Cell
                        key={`cell-${index}`}
                        fill={entry.categoryColor || DEFAULT_COLORS[index % DEFAULT_COLORS.length]}
                      />
                    ))}
                  </Pie>
                </PieChart>
              </ResponsiveContainer>

              {/* Center Overlay */}
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                <span className="text-[10px] text-slate-500 dark:text-slate-400 uppercase tracking-wider font-medium">
                  Total
                </span>
                <span className="text-sm font-bold font-mono text-slate-900 dark:text-white">
                  {formatCurrency(data.totalExpense, currency)}
                </span>
              </div>
            </div>

            {/* Category Breakdown Legend List */}
            <div className="md:col-span-7 space-y-2.5 max-h-60 overflow-y-auto pr-1">
              {data.categories.map((cat, idx) => (
                <div
                  key={cat.categoryId || idx}
                  className="flex items-center justify-between p-2 rounded-[4px] bg-slate-50 dark:bg-[#07080D]/60 border border-slate-200 dark:border-white/[0.06] hover:bg-slate-100 dark:hover:bg-[#07080D]/90 transition-colors text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{
                        backgroundColor: cat.categoryColor || DEFAULT_COLORS[idx % DEFAULT_COLORS.length],
                      }}
                    />
                    <span className="text-slate-800 dark:text-slate-200 font-medium truncate">{cat.categoryName}</span>
                  </div>
                  <div className="flex items-center gap-3 shrink-0 font-mono">
                    <span className="text-slate-500 dark:text-slate-400 text-[11px]">{cat.percentage}%</span>
                    <span className="font-bold text-slate-900 dark:text-white">
                      {formatCurrency(cat.amount, currency)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="h-60 flex flex-col items-center justify-center border border-dashed border-slate-200 dark:border-white/[0.08] rounded-[4px] p-6 text-center bg-slate-50 dark:bg-[#07080D]/40">
            <PieChartIcon className="w-8 h-8 text-slate-400 dark:text-slate-600 mb-2" />
            <p className="text-xs text-slate-600 dark:text-slate-400 font-medium">No expenses logged for this timeframe.</p>
            <p className="text-[11px] text-slate-500 mt-1">
              Log transactions to see automatic category breakdown charts.
            </p>
          </div>
        )}
      </div>
    </Card>
  );
};

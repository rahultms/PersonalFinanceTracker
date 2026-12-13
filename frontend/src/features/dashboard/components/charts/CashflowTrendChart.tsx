import React, { useState, useEffect } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  Legend,
} from 'recharts';
import { api } from '../../../../services/api.ts';
import { IncomeExpenseTrendPoint } from '../../../../types/index.ts';
import { formatCurrency } from '../../../../utils/formatters.ts';
import { RefreshCw } from 'lucide-react';
import { useTheme } from '../../../../context/ThemeContext.tsx';
import { Card } from '../../../../components/common/Card.tsx';

interface CashflowTrendChartProps {
  currency: string;
}

export const CashflowTrendChart: React.FC<CashflowTrendChartProps> = ({ currency }) => {
  const { isDark } = useTheme();
  const [data, setData] = useState<IncomeExpenseTrendPoint[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const fetchTrend = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.dashboard.getIncomeExpenseTrend(6);
      setData(res);
    } catch (err: any) {
      console.error('Error loading cashflow trend:', err);
      setError(err.message || 'Failed to load cashflow trend');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchTrend();
  }, []);

  const CustomTooltip = ({ active, payload, label }: any) => {
    if (active && payload && payload.length) {
      const point = payload[0].payload as IncomeExpenseTrendPoint;
      return (
        <div className="surface-tooltip backdrop-blur-md p-3.5 rounded-[4px] text-left min-w-[200px]">
          <p className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">{point.fullLabel || label}</p>
          <div className="space-y-1.5 text-xs">
            <div className="flex items-center justify-between gap-3">
              <span className="text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-emerald-500" /> Inflow
              </span>
              <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                {formatCurrency(point.income, currency)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-rose-600 dark:text-rose-400 flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-rose-500" /> Outflow
              </span>
              <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                {formatCurrency(point.expense, currency)}
              </span>
            </div>
            <div className="pt-1.5 border-t border-slate-200 dark:border-white/[0.08] flex items-center justify-between gap-3">
              <span className="text-slate-500 dark:text-slate-400">Net Retained</span>
              <span
                className={`font-mono font-bold ${
                  point.savings >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {formatCurrency(point.savings, currency)} ({point.savingsRate}%)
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
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <h3 className="text-base font-semibold text-slate-900 dark:text-white tracking-tight">
            Cashflow & Velocity
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            6-Month comparative inflow vs outflow velocity
          </p>
        </div>

        {/* Legend pills */}
        <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
            <span>Income</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-rose-500" />
            <span>Expenses</span>
          </div>
        </div>
      </div>

      <div className="h-64 sm:h-72 w-full">
        {isLoading ? (
          <div className="h-full flex items-center justify-center animate-pulse bg-slate-100 dark:bg-[#07080D]/40 rounded-[4px]">
            <RefreshCw className="w-6 h-6 text-slate-400 dark:text-slate-600 animate-spin" />
          </div>
        ) : error ? (
          <div className="h-full flex flex-col items-center justify-center p-4 text-center">
            <p className="text-xs text-rose-500 dark:text-rose-400 mb-2">{error}</p>
            <button onClick={fetchTrend} className="text-xs text-violet-600 dark:text-violet-400 hover:underline">
              Retry
            </button>
          </div>
        ) : data && data.length > 0 ? (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={data}
              margin={{ top: 10, right: 10, left: -20, bottom: 0 }}
              barGap={4}
            >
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
                  if (Math.abs(val) >= 1000000) return `${(val / 1000000).toFixed(1)}M`;
                  if (Math.abs(val) >= 1000) return `${(val / 1000).toFixed(0)}k`;
                  return String(val);
                }}
              />
              <Tooltip content={<CustomTooltip />} />
              <Bar
                dataKey="income"
                fill="#10B981"
                radius={[4, 4, 0, 0]}
                maxBarSize={32}
              />
              <Bar
                dataKey="expense"
                fill="#F43F5E"
                radius={[4, 4, 0, 0]}
                maxBarSize={32}
              />
            </BarChart>
          </ResponsiveContainer>
        ) : (
          <div className="h-full flex items-center justify-center border border-dashed border-slate-200 dark:border-white/[0.08] rounded-[4px] bg-slate-50 dark:bg-[#07080D]/40">
            <p className="text-xs text-slate-500 dark:text-slate-400">No cashflow data recorded yet.</p>
          </div>
        )}
      </div>
    </Card>
  );
};

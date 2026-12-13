import React from 'react';
import { NavView } from '../../../components/layout/Sidebar.tsx';
import { Button } from '../../../components/common/Button.tsx';
import {
  TrendingUp,
  Target,
  ShieldCheck,
  Bell,
  BarChart3,
  Bot,
  Layers,
  Sparkles,
} from 'lucide-react';

interface FutureModulePlaceholderProps {
  view: NavView;
  onNavigateToDashboard: () => void;
}

interface ModuleInfo {
  title: string;
  phase: string;
  icon: React.ReactNode;
  tagline: string;
  description: string;
  plannedFeatures: string[];
}

export const FutureModulePlaceholder: React.FC<FutureModulePlaceholderProps> = ({
  view,
  onNavigateToDashboard,
}) => {
  const getModuleInfo = (): ModuleInfo => {
    switch (view) {
      case 'investments':
        return {
          title: 'Investments & Portfolio',
          phase: 'Module Preview',
          icon: <TrendingUp className="w-8 h-8 text-violet-600 dark:text-violet-400" />,
          tagline: 'Equities, Mutual Funds, SIPs, ETFs & Sovereign Gold',
          description:
            'Advanced asset-tagging primitives engineered to seamlessly plug into stock broker APIs, MF Central, and automated NAV daily mark-to-market portfolio synchronization.',
          plannedFeatures: [
            'Direct Stocks & US Equities Tracking',
            'Mutual Fund Folio Imports & NAV Sync',
            'Automated SIP recurring deduction schedules',
            'Sovereign Gold Bonds (SGB) & Fixed Deposits',
            'XIRR, CAGR & Benchmark performance curves',
          ],
        };
      case 'goals':
        return {
          title: 'Financial Goals & Milestones',
          phase: 'Module Preview',
          icon: <Target className="w-8 h-8 text-emerald-600 dark:text-emerald-400" />,
          tagline: 'Target-based wealth accumulation and bucket allocations',
          description:
            'Link your accounts, assets, and monthly savings rate directly into goal-directed buckets like Retirement, Home Down Payment, or Emergency Fund.',
          plannedFeatures: [
            'Target Date & Corpus calculations',
            'Dynamic goal progress tracking based on Net Worth',
            'Smart monthly contribution recommendation',
            'Inflation-adjusted corpus projections',
          ],
        };
      case 'insurance':
        return {
          title: 'Insurance Policies Ledger',
          phase: 'Module Preview',
          icon: <ShieldCheck className="w-8 h-8 text-cyan-600 dark:text-cyan-400" />,
          tagline: 'Term life, health covers, motor insurance, and sum assured',
          description:
            'A unified vault for policy renewals, cover amount adequacy checks, and emergency claim document organization.',
          plannedFeatures: [
            'Health, Term & Critical Illness tracking',
            'Sum Assured vs. Liability coverage gap analysis',
            'Annual premium calendar & auto-expense booking',
          ],
        };
      case 'reminders':
        return {
          title: 'Bill & EMI Reminders',
          phase: 'Module Preview',
          icon: <Bell className="w-8 h-8 text-amber-600 dark:text-amber-400" />,
          tagline: 'Scheduled recurring dues, utility bills, and EMI alerts',
          description:
            'Never miss a credit card bill or loan installment with calendar-linked automated reminder notifications.',
          plannedFeatures: [
            'Loan EMI due date alerts',
            'Credit card statement cycle tracker',
            'Recurring subscription manager',
          ],
        };
      case 'reports':
        return {
          title: 'Advanced Financial Analytics',
          phase: 'Module Preview',
          icon: <BarChart3 className="w-8 h-8 text-violet-600 dark:text-violet-400" />,
          tagline: 'Annual P&L, multi-year cashflow, and tax estimation reports',
          description:
            'Exportable PDF/CSV balance sheets and visual category Sankey diagrams powered by the transaction ledger.',
          plannedFeatures: [
            'Interactive Sankey cashflow diagrams',
            'Monthly & annual income/expense trendlines',
            'Tax deductible section calculations',
          ],
        };
      case 'ai-assistant':
        return {
          title: 'AI Wealth Advisor',
          phase: 'Module Preview',
          icon: <Bot className="w-8 h-8 text-rose-600 dark:text-rose-400" />,
          tagline: 'Intelligent financial insights & spending audits',
          description:
            'Autonomous intelligence that evaluates your monthly savings rate, flags anomalous recurring charges, and suggests portfolio rebalancing.',
          plannedFeatures: [
            'Natural language financial queries ("How much did I spend on dining last quarter?")',
            'Automated monthly health score & advice',
            'Budget anomaly & leak detection',
          ],
        };
      default:
        return {
          title: 'Upcoming Module',
          phase: 'Module Preview',
          icon: <Layers className="w-8 h-8 text-violet-600 dark:text-violet-400" />,
          tagline: 'Part of the Personal Wealth OS expansion roadmap',
          description: 'This module is scheduled for development in subsequent system updates.',
          plannedFeatures: ['Modular integration with existing database'],
        };
    }
  };

  const info = getModuleInfo();

  return (
    <div className="space-y-6 text-left pb-12 max-w-4xl">
      {/* Banner */}
      <div className="relative overflow-hidden rounded-3xl bg-white dark:bg-[#0F1118] border border-slate-200 dark:border-white/[0.08] p-8 shadow-sm">
        <div className="absolute top-0 right-0 w-80 h-80 bg-violet-500/5 rounded-full blur-3xl pointer-events-none" />

        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="flex items-start gap-4">
            <div className="w-14 h-14 rounded-2xl bg-slate-50 dark:bg-[#141724] border border-slate-200 dark:border-white/[0.08] flex items-center justify-center shrink-0 shadow-xs">
              {info.icon}
            </div>
            <div>
              <span className="text-[11px] font-mono uppercase font-bold tracking-widest px-2.5 py-0.5 rounded-[4px] bg-violet-50 dark:bg-violet-500/10 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-500/20">
                {info.phase}
              </span>
              <h2 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white tracking-tight mt-2">
                {info.title}
              </h2>
              <p className="text-sm font-medium text-slate-600 dark:text-slate-300 mt-1">{info.tagline}</p>
            </div>
          </div>

          <Button
            onClick={onNavigateToDashboard}
            size="sm"
            variant="outline"
            className="shrink-0 min-h-[44px] sm:min-h-[38px]"
          >
            Back to Dashboard
          </Button>
        </div>
      </div>

      {/* Details Card */}
      <div className="bg-white dark:bg-[#0F1118] border border-slate-200 dark:border-white/[0.08] rounded-3xl p-6 sm:p-8 shadow-sm space-y-6">
        <div>
          <h3 className="text-base font-semibold text-slate-900 dark:text-white tracking-tight mb-2">
            System Integration
          </h3>
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">{info.description}</p>
        </div>

        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-3">
            Planned Capabilities
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {info.plannedFeatures.map((feat, idx) => (
              <div
                key={idx}
                className="flex items-center gap-3 p-3.5 rounded-2xl bg-slate-50 dark:bg-[#07080D]/80 border border-slate-200 dark:border-white/[0.06] text-sm text-slate-800 dark:text-slate-200"
              >
                <div className="w-2 h-2 rounded-full bg-violet-500 dark:bg-violet-400 shrink-0" />
                <span>{feat}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-violet-50 dark:bg-violet-500/5 border border-violet-200 dark:border-violet-500/20 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Sparkles className="w-4 h-4 text-violet-600 dark:text-violet-400 shrink-0" />
            <p className="text-xs text-violet-900 dark:text-violet-300">
              Live Core Engine active. Your accounts, transactions, assets & liabilities are live and synced in real-time.
            </p>
          </div>
          <Button onClick={onNavigateToDashboard} size="sm" variant="primary">
            Explore Dashboard
          </Button>
        </div>
      </div>
    </div>
  );
};

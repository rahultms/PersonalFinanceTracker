import React from 'react';
import {
  LayoutDashboard,
  ArrowLeftRight,
  Landmark,
  Building2,
  FileSpreadsheet,
  Tags,
  Settings,
  TrendingUp,
  Target,
  ShieldCheck,
  Bell,
  BarChart3,
  Bot,
  X,
  Zap,
  Layers,
  Calendar,
  ArrowDownUp,
  Receipt,
} from 'lucide-react';
import { cn } from '../../utils/formatters.ts';
import { Card } from '../common/Card.tsx';

export type NavView =
  | 'dashboard'
  | 'transactions'
  | 'accounts'
  | 'assets'
  | 'liabilities'
  | 'categories'
  | 'import-export'
  | 'settings'
  | 'investments'
  | 'portfolio'
  | 'investments-analytics'
  | 'investment-analytics'
  | 'investments_analytics'
  | 'investments-accounts'
  | 'investments-holdings'
  | 'investments-transactions'
  | 'investments-sips'
  | 'sip-schedule'
  | 'sip_schedule'
  | 'sips'
  | 'goals'
  | 'investments-goals'
  | 'tax'
  | 'capital-gains'
  | 'insurance'
  | 'reminders'
  | 'reports'
  | 'ai-assistant';

export const isNavViewActive = (currentView: string, itemId: string): boolean => {
  const normCurrent = currentView.toLowerCase().replace(/[-_]/g, '');
  const normItem = itemId.toLowerCase().replace(/[-_]/g, '');

  if (itemId === 'investments' || itemId === 'portfolio') {
    return ['investments', 'portfolio', 'portfoliooverview'].includes(normCurrent);
  }
  if (itemId === 'investments-analytics' || itemId === 'investment-analytics') {
    return ['investmentsanalytics', 'investmentanalytics', 'analytics'].includes(normCurrent);
  }
  if (itemId === 'investments-sips' || itemId === 'sip-schedule' || itemId === 'sips' || itemId === 'sip_schedule') {
    return ['investmentssips', 'sipschedule', 'sipschedules', 'sips', 'sip'].includes(normCurrent);
  }
  if (itemId === 'goals' || itemId === 'investments-goals') {
    return ['goals', 'investmentgoals', 'investmentsgoals', 'goal'].includes(normCurrent);
  }
  if (itemId === 'tax' || itemId === 'capital-gains') {
    return ['tax', 'capitalgains', 'capitalgain', 'taxes'].includes(normCurrent);
  }
  if (itemId === 'import-export' || itemId === 'data') {
    return ['importexport', 'import', 'export', 'data', 'import_export'].includes(normCurrent);
  }
  return normCurrent === normItem;
};

interface SidebarProps {
  currentView: NavView;
  onSelectView: (view: NavView) => void;
  isOpen: boolean;
  onClose: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  currentView,
  onSelectView,
  isOpen,
  onClose,
}) => {
  const mainNavItems = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'transactions', label: 'Transactions', icon: ArrowLeftRight },
    { id: 'accounts', label: 'Accounts & Wallets', icon: Landmark },
    { id: 'assets', label: 'Assets Portfolio', icon: Building2 },
    { id: 'liabilities', label: 'Liabilities & Loans', icon: FileSpreadsheet },
    { id: 'categories', label: 'Categories', icon: Tags },
    { id: 'import-export', label: 'Import / Export', icon: ArrowDownUp },
    { id: 'settings', label: 'Settings & Profile', icon: Settings },
  ];

  const futureNavItems = [
    { id: 'investments', label: 'Investments & SIPs', icon: TrendingUp },
    { id: 'goals', label: 'Financial Goals', icon: Target },
    { id: 'insurance', label: 'Insurance Policies', icon: ShieldCheck },
    { id: 'reminders', label: 'Bill Reminders', icon: Bell },
    { id: 'reports', label: 'Advanced Analytics', icon: BarChart3 },
    { id: 'ai-assistant', label: 'AI Wealth Advisor', icon: Bot },
  ];

  return (
    <>
      {/* Mobile backdrop */}
      {isOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/45 dark:bg-black/80 backdrop-blur-sm lg:hidden"
          onClick={onClose}
        />
      )}

      {/* Sidebar container: Fixed full height, single scroll container */}
      <aside
        id="desktop-sidebar"
        style={{ height: '100dvh', maxHeight: '100dvh' }}
        className={cn(
          'fixed lg:static top-0 bottom-0 left-0 z-50 w-72 h-[100dvh] max-h-[100dvh] shrink-0 bg-white border-r border-slate-200 dark:bg-[#0A0C13] dark:border-white/[0.07] flex flex-col overflow-hidden transition-transform duration-300 ease-in-out',
          isOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        )}
      >
        {/* Brand Header (Fixed) */}
        <div
          id="sidebar-header"
          className="h-16 shrink-0 flex items-center justify-between px-6 border-b border-slate-200 dark:border-white/[0.07] bg-white dark:bg-[#0A0C13]"
        >
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-violet-600 via-indigo-500 to-cyan-400 p-[1px] shadow-lg shadow-violet-500/20">
              <div className="w-full h-full bg-slate-50 dark:bg-[#0A0C13] rounded-[11px] flex items-center justify-center">
                <Zap className="w-5 h-5 text-violet-600 dark:text-cyan-400 fill-violet-600/20 dark:fill-cyan-400/20" />
              </div>
            </div>
            <div>
              <span className="font-bold tracking-tight text-slate-900 dark:text-white text-base">FinTracker</span>
              <span className="block text-[10px] uppercase font-mono tracking-widest text-violet-600 dark:text-violet-400 font-semibold">
                Wealth OS
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="lg:hidden inline-flex items-center justify-center w-9 h-9 text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white rounded-xl hover:bg-slate-100 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
            title="Close navigation menu"
            aria-label="Close navigation menu"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation list (Scrolls independently: flex: 1, min-height: 0, overflow-y: auto) */}
        <div
          id="sidebar-nav-container"
          style={{ flex: '1 1 0%', minHeight: 0, overflowY: 'auto' }}
          className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden sidebar-scroll px-4 py-4 space-y-5"
        >
          {/* Overview */}
          <div>
            <p className="px-3 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
              Overview
            </p>
            <button
              id="nav-item-dashboard"
              data-testid="nav-item-dashboard"
              data-nav="dashboard"
              data-view="dashboard"
              aria-label="Dashboard"
              aria-current={isNavViewActive(currentView, 'dashboard') ? 'page' : undefined}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onSelectView('dashboard');
                onClose();
              }}
              className={cn(
                'w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all duration-150 text-left cursor-pointer group min-h-[44px] sm:min-h-[40px]',
                isNavViewActive(currentView, 'dashboard')
                  ? 'bg-violet-50 text-violet-700 border border-violet-200 shadow-xs dark:bg-violet-600/15 dark:text-violet-200 dark:border-violet-500/30 dark:shadow-violet-600/10'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-white/[0.04] border border-transparent'
              )}
            >
              <LayoutDashboard
                className={cn(
                  'w-4 h-4 transition-colors',
                  isNavViewActive(currentView, 'dashboard')
                    ? 'text-violet-600 dark:text-violet-400'
                    : 'text-slate-400 group-hover:text-slate-600 dark:text-slate-400 dark:group-hover:text-slate-300'
                )}
              />
              <span className="flex-1">Dashboard</span>
              {isNavViewActive(currentView, 'dashboard') && (
                <span className="w-1.5 h-1.5 rounded-full bg-violet-600 dark:bg-violet-400 shadow-xs shadow-violet-400" />
              )}
            </button>
          </div>

          {/* Money */}
          <div>
            <p className="px-3 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
              Money & Ledger
            </p>
            <div className="space-y-1">
              {[
                { id: 'transactions', label: 'Transactions', icon: ArrowLeftRight },
                { id: 'accounts', label: 'Accounts', icon: Landmark },
                { id: 'categories', label: 'Categories', icon: Tags },
              ].map((item) => {
                const Icon = item.icon;
                const isActive = currentView === item.id;
                return (
                  <button
                    key={item.id}
                    id={`nav-item-${item.id}`}
                    type="button"
                    onClick={() => {
                      onSelectView(item.id as NavView);
                      onClose();
                    }}
                    className={cn(
                      'w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all duration-150 text-left cursor-pointer group min-h-[44px] sm:min-h-[40px]',
                      isActive
                        ? 'bg-violet-50 text-violet-700 border border-violet-200 shadow-xs dark:bg-violet-600/15 dark:text-violet-200 dark:border-violet-500/30 dark:shadow-violet-600/10'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-white/[0.04] border border-transparent'
                    )}
                  >
                    <Icon
                      className={cn(
                        'w-4 h-4 transition-colors',
                        isActive
                          ? 'text-violet-600 dark:text-violet-400'
                          : 'text-slate-400 group-hover:text-slate-600 dark:text-slate-400 dark:group-hover:text-slate-300'
                      )}
                    />
                    <span className="flex-1">{item.label}</span>
                    {isActive && (
                      <span className="w-1.5 h-1.5 rounded-full bg-violet-600 dark:bg-violet-400 shadow-xs shadow-violet-400" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Wealth */}
          <div>
            <p className="px-3 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
              Net Worth Assets
            </p>
            <div className="space-y-1">
              {[
                { id: 'assets', label: 'Assets', icon: Building2 },
                { id: 'liabilities', label: 'Liabilities', icon: FileSpreadsheet },
              ].map((item) => {
                const Icon = item.icon;
                const isActive = currentView === item.id;
                return (
                  <button
                    key={item.id}
                    id={`nav-item-${item.id}`}
                    type="button"
                    onClick={() => {
                      onSelectView(item.id as NavView);
                      onClose();
                    }}
                    className={cn(
                      'w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all duration-150 text-left cursor-pointer group min-h-[44px] sm:min-h-[40px]',
                      isActive
                        ? 'bg-violet-50 text-violet-700 border border-violet-200 shadow-xs dark:bg-violet-600/15 dark:text-violet-200 dark:border-violet-500/30 dark:shadow-violet-600/10'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-white/[0.04] border border-transparent'
                    )}
                  >
                    <Icon
                      className={cn(
                        'w-4 h-4 transition-colors',
                        isActive
                          ? 'text-violet-600 dark:text-violet-400'
                          : 'text-slate-400 group-hover:text-slate-600 dark:text-slate-400 dark:group-hover:text-slate-300'
                      )}
                    />
                    <span className="flex-1">{item.label}</span>
                    {isActive && (
                      <span className="w-1.5 h-1.5 rounded-full bg-violet-600 dark:bg-violet-400 shadow-xs shadow-violet-400" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Investments Section */}
          <div>
            <p className="px-3 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5 flex items-center justify-between">
              <span>Investments</span>
            </p>
            <div className="space-y-1">
              {[
                {
                  id: 'investments',
                  label: 'Portfolio',
                  icon: TrendingUp,
                  primaryId: 'nav-item-portfolio',
                  altId: 'nav-item-investments',
                  testId: 'nav-item-portfolio',
                  dataNav: 'portfolio',
                },
                {
                  id: 'investments-analytics',
                  label: 'Analytics',
                  icon: BarChart3,
                  primaryId: 'nav-item-investments-analytics',
                  altId: 'nav-item-investment-analytics',
                  testId: 'nav-item-investments-analytics',
                  dataNav: 'investments-analytics',
                },
                {
                  id: 'investments-accounts',
                  label: 'Investment Accounts',
                  icon: Landmark,
                  primaryId: 'nav-item-investments-accounts',
                  testId: 'nav-item-investments-accounts',
                  dataNav: 'investments-accounts',
                },
                {
                  id: 'investments-holdings',
                  label: 'Holdings',
                  icon: Layers,
                  primaryId: 'nav-item-investments-holdings',
                  testId: 'nav-item-investments-holdings',
                  dataNav: 'investments-holdings',
                },
                {
                  id: 'investments-transactions',
                  label: 'Investment Transactions',
                  icon: ArrowLeftRight,
                  primaryId: 'nav-item-investments-transactions',
                  testId: 'nav-item-investments-transactions',
                  dataNav: 'investments-transactions',
                },
                {
                  id: 'investments-sips',
                  label: 'SIP Schedule',
                  icon: Calendar,
                  primaryId: 'nav-item-sip-schedule',
                  altId: 'nav-item-investments-sips',
                  testId: 'nav-item-sip-schedule',
                  dataNav: 'sip-schedule',
                },
                {
                  id: 'goals',
                  label: 'Investment Goals',
                  icon: Target,
                  primaryId: 'nav-item-goals',
                  altId: 'nav-item-investments-goals',
                  testId: 'nav-item-goals',
                  dataNav: 'goals',
                },
                {
                  id: 'tax',
                  label: 'Tax & Capital Gains',
                  icon: Receipt,
                  primaryId: 'nav-item-tax',
                  altId: 'nav-item-capital-gains',
                  testId: 'nav-item-tax',
                  dataNav: 'tax',
                },
              ].map((item) => {
                const Icon = item.icon;
                const isActive = isNavViewActive(currentView, item.id);
                return (
                  <button
                    key={item.id}
                    id={item.primaryId}
                    data-testid={item.testId}
                    data-nav={item.dataNav}
                    data-view={item.id}
                    data-alt-id={item.altId}
                    aria-label={item.label}
                    aria-current={isActive ? 'page' : undefined}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectView(item.id as NavView);
                      onClose();
                    }}
                    className={cn(
                      'w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all duration-150 text-left cursor-pointer group min-h-[44px] sm:min-h-[40px] relative',
                      isActive
                        ? 'bg-violet-50 text-violet-700 border border-violet-200 shadow-xs dark:bg-violet-600/15 dark:text-violet-200 dark:border-violet-500/30 dark:shadow-violet-600/10'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-white/[0.04] border border-transparent'
                    )}
                  >
                    {item.altId && (
                      <span id={item.altId} className="sr-only" aria-hidden="true" />
                    )}
                    <Icon
                      className={cn(
                        'w-4 h-4 transition-colors',
                        isActive
                          ? 'text-violet-600 dark:text-violet-400'
                          : 'text-slate-400 group-hover:text-slate-600 dark:text-slate-400 dark:group-hover:text-slate-300'
                      )}
                    />
                    <span className="flex-1">{item.label}</span>
                    {isActive && (
                      <span className="w-1.5 h-1.5 rounded-full bg-violet-600 dark:bg-violet-400 shadow-xs shadow-violet-400" />
                    )}
                  </button>
                );
              })}

              {/* Future Investment Submodules (Visually subtle) */}
              <div className="pt-2 px-2">
                <div className="flex flex-wrap gap-1">
                  {['Stocks', 'Mutual Funds', 'ETFs', 'Gold / SGB', 'FD / RD', 'Bonds', 'SIP'].map((mod) => (
                    <span
                      key={mod}
                      className="text-[10px] font-medium px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200 dark:bg-white/[0.02] dark:text-slate-400/80 dark:border-white/[0.04] select-none"
                    >
                      {mod}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Plan & Wealth Modules */}
          <div>
            <p className="px-3 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
              Wealth Modules
            </p>
            <div className="space-y-1">
              {[
                { id: 'insurance', label: 'Insurance', icon: ShieldCheck, isPreview: false },
                { id: 'reminders', label: 'Reminders', icon: Bell, isPreview: true },
              ].map((item) => {
                const Icon = item.icon;
                const isActive = isNavViewActive(currentView, item.id);
                return (
                  <button
                    key={item.id}
                    id={`nav-item-${item.id}`}
                    data-testid={`nav-item-${item.id}`}
                    data-nav={item.id}
                    data-view={item.id}
                    aria-label={item.label}
                    aria-current={isActive ? 'page' : undefined}
                    type="button"
                    onClick={() => {
                      onSelectView(item.id as NavView);
                      onClose();
                    }}
                    className={cn(
                      'w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl font-medium transition-all duration-150 text-left cursor-pointer group min-h-[44px]',
                      item.isPreview ? 'text-xs sm:min-h-[38px]' : 'text-sm sm:min-h-[40px]',
                      isActive
                        ? item.isPreview
                          ? 'bg-slate-100 text-slate-900 border border-slate-200 dark:bg-[#141724] dark:text-slate-200 dark:border-white/[0.1]'
                          : 'bg-violet-50 text-violet-700 border border-violet-200 shadow-xs dark:bg-violet-600/15 dark:text-violet-200 dark:border-violet-500/30 dark:shadow-violet-600/10'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-white/[0.04] border border-transparent'
                    )}
                  >
                    <div className="flex items-center gap-3 truncate">
                      <Icon
                        className={cn(
                          'w-4 h-4 transition-colors shrink-0',
                          isActive && !item.isPreview
                            ? 'text-violet-600 dark:text-violet-400'
                            : 'text-slate-400 group-hover:text-slate-600 dark:text-slate-400 dark:group-hover:text-slate-300'
                        )}
                      />
                      <span className="truncate">{item.label}</span>
                    </div>
                    {item.isPreview ? (
                      <span className="text-[9px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200 dark:bg-[#141724] dark:text-slate-400 dark:border-white/[0.06] shrink-0">
                        Preview
                      </span>
                    ) : isActive ? (
                      <span className="w-1.5 h-1.5 rounded-full bg-violet-600 dark:bg-violet-400 shadow-xs shadow-violet-400 shrink-0" />
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Analytics & Preferences */}
          <div>
            <p className="px-3 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
              System
            </p>
            <div className="space-y-1">
              {[
                { id: 'reports', label: 'Reports', icon: BarChart3, badge: 'Preview' },
                { id: 'settings', label: 'Settings', icon: Settings },
              ].map((item) => {
                const Icon = item.icon;
                const isActive = currentView === item.id;
                return (
                  <button
                    key={item.id}
                    id={`nav-item-${item.id}`}
                    type="button"
                    onClick={() => {
                      onSelectView(item.id as NavView);
                      onClose();
                    }}
                    className={cn(
                      'w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all duration-150 text-left cursor-pointer group min-h-[44px] sm:min-h-[40px]',
                      isActive
                        ? 'bg-violet-50 text-violet-700 border border-violet-200 shadow-xs dark:bg-violet-600/15 dark:text-violet-200 dark:border-violet-500/30 dark:shadow-violet-600/10'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-white/[0.04] border border-transparent'
                    )}
                  >
                    <div className="flex items-center gap-3 truncate">
                      <Icon
                        className={cn(
                          'w-4 h-4 transition-colors',
                          isActive
                            ? 'text-violet-600 dark:text-violet-400'
                            : 'text-slate-400 group-hover:text-slate-600 dark:text-slate-400 dark:group-hover:text-slate-300'
                        )}
                      />
                      <span className="truncate">{item.label}</span>
                    </div>
                    {item.badge ? (
                      <span className="text-[9px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200 dark:bg-[#141724] dark:text-slate-400 dark:border-white/[0.06] shrink-0">
                        {item.badge}
                      </span>
                    ) : isActive ? (
                      <span className="w-1.5 h-1.5 rounded-full bg-violet-600 dark:bg-violet-400 shadow-xs shadow-violet-400" />
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Footer info (Fixed) */}
        <div id="sidebar-footer" className="shrink-0 p-4 border-t border-slate-200 dark:border-white/[0.07] bg-slate-50 dark:bg-[#0A0C13]">
          <Card variant="default" padding="none" radius="2xl" className="p-3 text-xs text-slate-600 dark:text-slate-400">
            <div className="flex items-center justify-between text-slate-900 dark:text-slate-300 font-medium mb-1">
              <span>Database Engine</span>
              <span className="inline-flex items-center gap-1.5 text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                PostgreSQL Active
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
              ACID transaction ledger with real-time net worth computation.
            </p>
          </Card>
        </div>
      </aside>
    </>
  );
};

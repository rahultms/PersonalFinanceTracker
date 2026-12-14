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

      {/* Sidebar container: full height, relative overflow-hidden */}
      <aside
        id="desktop-sidebar"
        style={{ height: '100dvh', maxHeight: '100dvh' }}
        className={cn(
          'fixed lg:relative top-0 bottom-0 left-0 lg:inset-auto z-50 w-[244px] min-h-screen h-[100dvh] max-h-[100dvh] shrink-0 bg-[#F7F6FE] border-r border-slate-200/80 dark:bg-[#0A0C13] dark:border-white/[0.07] flex flex-col overflow-hidden transition-transform duration-300 ease-in-out',
          isOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        )}
      >
        {/* Fine 20px grid pattern + continuous full-height vertical shimmer wave (z-0, pointer-events-none) */}
        <div
          className="absolute inset-0 z-0 pointer-events-none select-none overflow-hidden sidebar-grid-bg"
          aria-hidden="true"
        >
          <div className="absolute inset-x-0 -top-full h-[200%] w-full pointer-events-none sidebar-shimmer sidebar-shimmer-wave" />
        </div>

        {/* Foreground Content Wrapper (relative z-10 above grid & shimmer wave) */}
        <div className="relative z-10 flex flex-col flex-1 min-h-0 h-full">
          {/* Brand Header (Fixed) */}
          <div
            id="sidebar-header"
            className="h-16 shrink-0 flex items-center justify-between px-4 border-b border-slate-200/75 dark:border-white/[0.07] bg-[#F2F0FF]/85 dark:bg-[#0F1118]/80 backdrop-blur-[1px]"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-[4px] bg-gradient-to-br from-[#5B3BFF] to-[#7452FF] flex items-center justify-center shadow-sm shadow-violet-600/30 border border-violet-400/30 shrink-0">
                <svg
                  viewBox="0 0 24 24"
                  className="w-[20px] h-[20px] text-white"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <path d="M21 18v1c0 1.1-.9 2-2 2H5c-1.11 0-2-.9-2-2V5c0-1.1.89-2 2-2h14c1.1 0 2 .9 2 2v1h-9c-1.11 0-2 .9-2 2v8c0 1.1.89 2 2 2h9zm-9-2h10V8H12v8zm4-2.5c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5z" />
                </svg>
              </div>
              <div className="min-w-0">
                <span className="font-display font-extrabold tracking-tight text-slate-950 dark:text-white text-[15px] leading-tight block truncate">FinTracker</span>
                <span className="block text-[10px] uppercase tracking-[0.09em] text-[#5B3BFF] dark:text-violet-400 font-bold mt-0.5">
                  Wealth OS
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="lg:hidden inline-flex items-center justify-center w-9 h-9 text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white rounded-[4px] hover:bg-slate-100 dark:hover:bg-white/[0.06] transition-colors cursor-pointer shrink-0"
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
            className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden sidebar-scroll px-3 py-4 space-y-5"
          >
            {/* Overview */}
            <div>
              <p className="px-3 text-[10px] font-bold uppercase tracking-[0.07em] text-slate-500 dark:text-slate-400 mb-2">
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
                  'w-full flex items-center gap-3 px-3 py-2 rounded-[4px] text-[13px] transition-all duration-150 text-left cursor-pointer group min-h-[42px] sm:min-h-[38px]',
                  isNavViewActive(currentView, 'dashboard')
                    ? 'sidebar-nav-active font-semibold bg-violet-50 text-violet-700 border border-violet-200 shadow-xs dark:bg-violet-600/15 dark:text-violet-200 dark:border-violet-500/30 dark:shadow-violet-600/10'
                    : 'font-medium text-slate-600 hover:text-slate-900 hover:bg-violet-500/[0.06] hover:translate-x-[2px] dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-white/[0.05] border border-transparent'
                )}
              >
                <LayoutDashboard
                  className={cn(
                    'w-[17px] h-[17px] transition-colors shrink-0',
                    isNavViewActive(currentView, 'dashboard')
                      ? 'text-violet-600 dark:text-violet-400'
                      : 'text-slate-500 group-hover:text-[#5B3BFF] dark:text-slate-400 dark:group-hover:text-violet-300'
                  )}
                />
                <span className="flex-1 truncate">Dashboard</span>
                {isNavViewActive(currentView, 'dashboard') && (
                  <span className="sidebar-active-dot w-1.5 h-1.5 rounded-full bg-violet-600 dark:bg-violet-400 shadow-xs shadow-violet-400 animate-pulse shrink-0" />
                )}
              </button>
            </div>

            {/* Money */}
            <div>
              <p className="px-3 text-[10px] font-bold uppercase tracking-[0.07em] text-slate-500 dark:text-slate-400 mb-2">
                Money & Ledger
              </p>
              <div className="space-y-0.5">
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
                        'w-full flex items-center gap-3 px-3 py-2 rounded-[4px] text-[13px] transition-all duration-150 text-left cursor-pointer group min-h-[42px] sm:min-h-[36px]',
                        isActive
                          ? 'sidebar-nav-active font-semibold bg-violet-50 text-violet-700 border border-violet-200 shadow-xs dark:bg-violet-600/15 dark:text-violet-200 dark:border-violet-500/30 dark:shadow-violet-600/10'
                          : 'font-medium text-slate-600 hover:text-slate-900 hover:bg-violet-500/[0.06] hover:translate-x-[2px] dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-white/[0.05] border border-transparent'
                      )}
                    >
                      <Icon
                        className={cn(
                          'w-[17px] h-[17px] transition-colors shrink-0',
                          isActive
                            ? 'text-violet-600 dark:text-violet-400'
                            : 'text-slate-500 group-hover:text-[#5B3BFF] dark:text-slate-400 dark:group-hover:text-violet-300'
                        )}
                      />
                      <span className="flex-1 truncate">{item.label}</span>
                      {isActive && (
                        <span className="sidebar-active-dot w-1.5 h-1.5 rounded-full bg-violet-600 dark:bg-violet-400 shadow-xs shadow-violet-400 animate-pulse shrink-0" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Wealth */}
            <div>
              <p className="px-3 text-[10px] font-bold uppercase tracking-[0.07em] text-slate-500 dark:text-slate-400 mb-2">
                Net Worth Assets
              </p>
              <div className="space-y-0.5">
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
                        'w-full flex items-center gap-3 px-3 py-2 rounded-[4px] text-[13px] transition-all duration-150 text-left cursor-pointer group min-h-[42px] sm:min-h-[36px]',
                        isActive
                          ? 'sidebar-nav-active font-semibold bg-violet-50 text-violet-700 border border-violet-200 shadow-xs dark:bg-violet-600/15 dark:text-violet-200 dark:border-violet-500/30 dark:shadow-violet-600/10'
                          : 'font-medium text-slate-600 hover:text-slate-900 hover:bg-violet-500/[0.06] hover:translate-x-[2px] dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-white/[0.05] border border-transparent'
                      )}
                    >
                      <Icon
                        className={cn(
                          'w-[17px] h-[17px] transition-colors shrink-0',
                          isActive
                            ? 'text-violet-600 dark:text-violet-400'
                            : 'text-slate-500 group-hover:text-[#5B3BFF] dark:text-slate-400 dark:group-hover:text-violet-300'
                        )}
                      />
                      <span className="flex-1 truncate">{item.label}</span>
                      {isActive && (
                        <span className="sidebar-active-dot w-1.5 h-1.5 rounded-full bg-violet-600 dark:bg-violet-400 shadow-xs shadow-violet-400 animate-pulse shrink-0" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Investments Section */}
            <div>
              <p className="px-3 text-[10px] font-bold uppercase tracking-[0.07em] text-slate-500 dark:text-slate-400 mb-2 flex items-center justify-between">
                <span>Investments</span>
              </p>
              <div className="space-y-0.5">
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
                        'w-full flex items-center gap-3 px-3 py-2 rounded-[4px] text-[13px] transition-all duration-150 text-left cursor-pointer group min-h-[42px] sm:min-h-[36px] relative',
                        isActive
                          ? 'sidebar-nav-active font-semibold bg-violet-50 text-violet-700 border border-violet-200 shadow-xs dark:bg-violet-600/15 dark:text-violet-200 dark:border-violet-500/30 dark:shadow-violet-600/10'
                          : 'font-medium text-slate-600 hover:text-slate-900 hover:bg-violet-500/[0.06] hover:translate-x-[2px] dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-white/[0.05] border border-transparent'
                      )}
                    >
                      {item.altId && (
                        <span id={item.altId} className="sr-only" aria-hidden="true" />
                      )}
                      <Icon
                        className={cn(
                          'w-[17px] h-[17px] transition-colors shrink-0',
                          isActive
                            ? 'text-violet-600 dark:text-violet-400'
                            : 'text-slate-500 group-hover:text-[#5B3BFF] dark:text-slate-400 dark:group-hover:text-violet-300'
                        )}
                      />
                      <span className="flex-1 truncate">{item.label}</span>
                      {isActive && (
                        <span className="sidebar-active-dot w-1.5 h-1.5 rounded-full bg-violet-600 dark:bg-violet-400 shadow-xs shadow-violet-400 animate-pulse shrink-0" />
                      )}
                    </button>
                  );
                })}

                {/* Future Investment Submodules (Visually subtle) */}
                <div className="pt-2 px-1.5">
                  <div className="flex flex-wrap gap-1">
                    {['Stocks', 'Mutual Funds', 'ETFs', 'Gold / SGB', 'FD / RD', 'Bonds', 'SIP'].map((mod) => (
                      <span
                        key={mod}
                        className="text-[10px] font-medium px-2 py-0.5 rounded-[4px] bg-slate-100 text-slate-600 border border-slate-200 dark:bg-white/[0.02] dark:text-slate-400/80 dark:border-white/[0.04] select-none"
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
              <p className="px-3 text-[10px] font-bold uppercase tracking-[0.07em] text-slate-500 dark:text-slate-400 mb-2">
                Wealth Modules
              </p>
              <div className="space-y-0.5">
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
                        'w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-[4px] transition-all duration-150 text-left cursor-pointer group min-h-[42px]',
                        item.isPreview ? 'text-xs sm:min-h-[34px]' : 'text-[13px] sm:min-h-[36px]',
                        isActive
                          ? item.isPreview
                            ? 'font-semibold bg-slate-100 text-slate-900 border border-slate-200 dark:bg-[#141724] dark:text-slate-200 dark:border-white/[0.1]'
                            : 'sidebar-nav-active font-semibold bg-violet-50 text-violet-700 border border-violet-200 shadow-xs dark:bg-violet-600/15 dark:text-violet-200 dark:border-violet-500/30 dark:shadow-violet-600/10'
                          : 'font-medium text-slate-600 hover:text-slate-900 hover:bg-violet-500/[0.06] hover:translate-x-[2px] dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-white/[0.05] border border-transparent'
                      )}
                    >
                      <div className="flex items-center gap-3 truncate">
                        <Icon
                          className={cn(
                            'w-[17px] h-[17px] transition-colors shrink-0',
                            isActive && !item.isPreview
                              ? 'text-violet-600 dark:text-violet-400'
                              : 'text-slate-500 group-hover:text-[#5B3BFF] dark:text-slate-400 dark:group-hover:text-violet-300'
                          )}
                        />
                        <span className="truncate">{item.label}</span>
                      </div>
                      {item.isPreview ? (
                        <span className="text-[9px] font-medium px-2 py-0.5 rounded-[4px] bg-slate-100 text-slate-600 border border-slate-200 dark:bg-[#141724] dark:text-slate-400 dark:border-white/[0.06] shrink-0">
                          Preview
                        </span>
                      ) : isActive ? (
                        <span className="sidebar-active-dot w-1.5 h-1.5 rounded-full bg-violet-600 dark:bg-violet-400 shadow-xs shadow-violet-400 animate-pulse shrink-0" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Analytics & Preferences */}
            <div>
              <p className="px-3 text-[10px] font-bold uppercase tracking-[0.07em] text-slate-500 dark:text-slate-400 mb-2">
                System
              </p>
              <div className="space-y-0.5">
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
                        'w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-[4px] text-[13px] transition-all duration-150 text-left cursor-pointer group min-h-[42px] sm:min-h-[36px]',
                        isActive
                          ? 'sidebar-nav-active font-semibold bg-violet-50 text-violet-700 border border-violet-200 shadow-xs dark:bg-violet-600/15 dark:text-violet-200 dark:border-violet-500/30 dark:shadow-violet-600/10'
                          : 'font-medium text-slate-600 hover:text-slate-900 hover:bg-violet-500/[0.06] hover:translate-x-[2px] dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-white/[0.05] border border-transparent'
                      )}
                    >
                      <div className="flex items-center gap-3 truncate">
                        <Icon
                          className={cn(
                            'w-[17px] h-[17px] transition-colors shrink-0',
                            isActive
                              ? 'text-violet-600 dark:text-violet-400'
                              : 'text-slate-500 group-hover:text-[#5B3BFF] dark:text-slate-400 dark:group-hover:text-violet-300'
                          )}
                        />
                        <span className="truncate">{item.label}</span>
                      </div>
                      {item.badge ? (
                        <span className="text-[9px] font-medium px-2 py-0.5 rounded-[4px] bg-slate-100 text-slate-600 border border-slate-200 dark:bg-[#141724] dark:text-slate-400 dark:border-white/[0.06] shrink-0">
                          {item.badge}
                        </span>
                      ) : isActive ? (
                        <span className="sidebar-active-dot w-1.5 h-1.5 rounded-full bg-violet-600 dark:bg-violet-400 shadow-xs shadow-violet-400 animate-pulse shrink-0" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Footer info (Fixed floating status card) */}
          <div id="sidebar-footer" className="shrink-0 p-3 pt-2 bg-transparent">
            <Card variant="default" padding="none" radius="2xl" className="p-3 rounded-[4px] text-xs text-slate-600 dark:text-slate-400 bg-white dark:bg-[#0F1118] shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <div className="flex items-center justify-between gap-2 text-slate-900 dark:text-slate-200 font-bold mb-1">
                <span className="truncate text-[12px]">Database Engine</span>
                <span className="inline-flex items-center gap-1.5 text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold shrink-0">
                  <span className="relative flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500 animate-pulse" />
                  </span>
                  Active
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-[1.45]">
                ACID ledger with real-time net worth sync.
              </p>
            </Card>
          </div>
        </div>
      </aside>
    </>
  );
};

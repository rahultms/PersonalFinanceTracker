import React from 'react';
import { ErrorBoundary } from '../components/common/ErrorBoundary.tsx';
import { DashboardView } from '../features/dashboard/pages/DashboardView.tsx';
import { TransactionsView } from '../features/transactions/pages/TransactionsView.tsx';
import { AccountsView } from '../features/accounts/pages/AccountsView.tsx';
import { AssetsView } from '../features/assets/pages/AssetsView.tsx';
import { LiabilitiesView } from '../features/liabilities/pages/LiabilitiesView.tsx';
import { CategoriesView } from '../features/categories/pages/CategoriesView.tsx';
import { SettingsView } from '../features/settings/pages/SettingsView.tsx';
import { ImportExportView } from '../features/settings/pages/ImportExportView.tsx';
import { InvestmentsOverview } from '../features/investments/pages/InvestmentsOverview.tsx';
import { InvestmentAnalyticsView } from '../features/investments/pages/InvestmentAnalyticsView.tsx';
import { InvestmentAccountsView } from '../features/investments/pages/InvestmentAccountsView.tsx';
import { HoldingsView } from '../features/investments/pages/HoldingsView.tsx';
import { InvestmentTransactionsView } from '../features/investments/pages/InvestmentTransactionsView.tsx';
import { SIPManagementView } from '../features/investments/pages/SIPManagementView.tsx';
import { InvestmentGoalsView } from '../features/investments/pages/InvestmentGoalsView.tsx';
import { TaxReportView } from '../features/investments/pages/TaxReportView.tsx';
import { InsuranceView } from '../features/insurance/pages/InsuranceView.tsx';
import { FutureModulePlaceholder } from '../features/future/pages/FutureModulePlaceholder.tsx';
import { NavView } from './routes/routeConfig.ts';
import { TransactionType, InvestmentTransactionType } from '../types/index.ts';

interface AppRoutesProps {
  currentView: NavView;
  refreshKey: number;
  onNavigate: (view: NavView | string) => void;
  onTriggerRefresh: () => void;
  onOpenTransactionModal: (defaultType?: TransactionType) => void;
  onOpenAccountModal: () => void;
  onOpenAssetModal: () => void;
  onOpenLiabilityModal: () => void;
  onOpenInvestAccountModal: () => void;
  onOpenInvestTransactionModal: (type?: InvestmentTransactionType, accountId?: string) => void;
}

export const AppRoutes: React.FC<AppRoutesProps> = ({
  currentView,
  refreshKey,
  onNavigate,
  onTriggerRefresh,
  onOpenTransactionModal,
  onOpenAccountModal,
  onOpenAssetModal,
  onOpenLiabilityModal,
  onOpenInvestAccountModal,
  onOpenInvestTransactionModal,
}) => {
  return (
    <>
      {currentView === 'dashboard' && (
        <ErrorBoundary fallbackTitle="Unable to load Dashboard" onReset={onTriggerRefresh}>
          <DashboardView
            key={refreshKey}
            onNavigate={onNavigate}
            onOpenTransactionModal={onOpenTransactionModal}
            onOpenAccountModal={onOpenAccountModal}
            onOpenAssetModal={onOpenAssetModal}
            onOpenLiabilityModal={onOpenLiabilityModal}
          />
        </ErrorBoundary>
      )}

      {currentView === 'transactions' && (
        <ErrorBoundary fallbackTitle="Unable to load Transactions" onReset={onTriggerRefresh}>
          <TransactionsView key={refreshKey} />
        </ErrorBoundary>
      )}

      {currentView === 'accounts' && (
        <ErrorBoundary fallbackTitle="Unable to load Accounts" onReset={onTriggerRefresh}>
          <AccountsView key={refreshKey} />
        </ErrorBoundary>
      )}

      {currentView === 'assets' && (
        <ErrorBoundary fallbackTitle="Unable to load Assets" onReset={onTriggerRefresh}>
          <AssetsView key={refreshKey} />
        </ErrorBoundary>
      )}

      {currentView === 'liabilities' && (
        <ErrorBoundary fallbackTitle="Unable to load Liabilities" onReset={onTriggerRefresh}>
          <LiabilitiesView key={refreshKey} />
        </ErrorBoundary>
      )}

      {currentView === 'categories' && (
        <ErrorBoundary fallbackTitle="Unable to load Categories" onReset={onTriggerRefresh}>
          <CategoriesView key={refreshKey} />
        </ErrorBoundary>
      )}

      {(currentView === 'investments' || currentView === 'portfolio') && (
        <ErrorBoundary fallbackTitle="Unable to load Portfolio" onReset={onTriggerRefresh}>
          <InvestmentsOverview
            key={refreshKey}
            onNavigate={onNavigate}
            onOpenAccountModal={onOpenInvestAccountModal}
            onOpenTransactionModal={() => onOpenInvestTransactionModal('BUY')}
          />
        </ErrorBoundary>
      )}

      {(currentView === 'investments-analytics' ||
        currentView === 'investment-analytics' ||
        currentView === 'investments_analytics') && (
        <ErrorBoundary fallbackTitle="Unable to load Investment Analytics" onReset={onTriggerRefresh}>
          <InvestmentAnalyticsView key={refreshKey} onNavigate={onNavigate} />
        </ErrorBoundary>
      )}

      {currentView === 'investments-accounts' && (
        <ErrorBoundary fallbackTitle="Unable to load Investment Accounts" onReset={onTriggerRefresh}>
          <InvestmentAccountsView
            key={refreshKey}
            onOpenNewTransaction={(accId) => onOpenInvestTransactionModal('BUY', accId)}
          />
        </ErrorBoundary>
      )}

      {currentView === 'investments-holdings' && (
        <ErrorBoundary fallbackTitle="Unable to load Holdings" onReset={onTriggerRefresh}>
          <HoldingsView
            key={refreshKey}
            onOpenTradeModal={() => onOpenInvestTransactionModal('BUY')}
          />
        </ErrorBoundary>
      )}

      {currentView === 'investments-transactions' && (
        <ErrorBoundary fallbackTitle="Unable to load Investment Transactions" onReset={onTriggerRefresh}>
          <InvestmentTransactionsView
            key={refreshKey}
            onTransactionReversed={onTriggerRefresh}
          />
        </ErrorBoundary>
      )}

      {(currentView === 'investments-sips' ||
        currentView === 'sip-schedule' ||
        currentView === 'sip_schedule' ||
        currentView === 'sips') && (
        <ErrorBoundary fallbackTitle="Unable to load SIP Schedule" onReset={onTriggerRefresh}>
          <SIPManagementView
            key={refreshKey}
            onNavigate={onNavigate}
            onOpenTradeModal={() => onOpenInvestTransactionModal('BUY')}
          />
        </ErrorBoundary>
      )}

      {(currentView === 'goals' || currentView === 'investments-goals') && (
        <ErrorBoundary fallbackTitle="Unable to load Investment Goals" onReset={onTriggerRefresh}>
          <InvestmentGoalsView key={refreshKey} onNavigate={onNavigate} />
        </ErrorBoundary>
      )}

      {currentView === 'import-export' && (
        <ErrorBoundary fallbackTitle="Unable to load Import / Export" onReset={onTriggerRefresh}>
          <ImportExportView key={refreshKey} onSuccessRefresh={onTriggerRefresh} />
        </ErrorBoundary>
      )}

      {(currentView === 'tax' || currentView === 'capital-gains') && (
        <ErrorBoundary fallbackTitle="Unable to load Tax & Capital Gains Schedule" onReset={onTriggerRefresh}>
          <TaxReportView key={refreshKey} />
        </ErrorBoundary>
      )}

      {currentView === 'settings' && (
        <ErrorBoundary fallbackTitle="Unable to load Settings" onReset={onTriggerRefresh}>
          <SettingsView key={refreshKey} onRefresh={onTriggerRefresh} />
        </ErrorBoundary>
      )}

      {currentView === 'insurance' && (
        <ErrorBoundary fallbackTitle="Unable to load Insurance Policies" onReset={onTriggerRefresh}>
          <InsuranceView key={refreshKey} />
        </ErrorBoundary>
      )}

      {['reminders', 'reports', 'ai-assistant'].includes(currentView) && (
        <ErrorBoundary fallbackTitle="Unable to load module preview" onReset={onTriggerRefresh}>
          <FutureModulePlaceholder
            key={refreshKey}
            view={currentView}
            onNavigateToDashboard={() => onNavigate('dashboard')}
          />
        </ErrorBoundary>
      )}
    </>
  );
};

import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { ThemeProvider } from '../context/ThemeContext.tsx';
import { AuthProvider, useAuth } from '../context/AuthContext.tsx';
import { ToastProvider } from '../components/common/Toast.tsx';
import { MainLayout } from '../components/layout/MainLayout.tsx';
import { AuthScreen } from '../features/auth/pages/AuthScreen.tsx';
import { AppRoutes } from './AppRoutes.tsx';
import { NavView, normalizeNavView, getViewTitle } from './routes/routeConfig.ts';

// Global Modals
import { TransactionModal } from '../features/transactions/components/TransactionModal.tsx';
import { AccountModal } from '../features/accounts/components/AccountModal.tsx';
import { AssetModal } from '../features/assets/components/AssetModal.tsx';
import { LiabilityModal } from '../features/liabilities/components/LiabilityModal.tsx';
import { InvestmentAccountModal } from '../features/investments/components/InvestmentAccountModal.tsx';
import { InvestmentTransactionModal } from '../features/investments/components/InvestmentTransactionModal.tsx';
import { TransactionType, InvestmentTransactionType } from '../types/index.ts';

export { normalizeNavView };

const MainAppContent: React.FC = () => {
  const { isAuthenticated, isLoading } = useAuth();
  const [currentView, setCurrentView] = useState<NavView>('dashboard');
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);

  // Global Modals State
  const [isTxModalOpen, setIsTxModalOpen] = useState(false);
  const [txModalType, setTxModalType] = useState<TransactionType>('EXPENSE');

  const [isAccountModalOpen, setIsAccountModalOpen] = useState(false);
  const [isAssetModalOpen, setIsAssetModalOpen] = useState(false);
  const [isLiabilityModalOpen, setIsLiabilityModalOpen] = useState(false);

  // Investment Modals State
  const [isInvestAccountModalOpen, setIsInvestAccountModalOpen] = useState(false);
  const [isInvestTxModalOpen, setIsInvestTxModalOpen] = useState(false);
  const [investTxDefaultType, setInvestTxDefaultType] = useState<InvestmentTransactionType>('BUY');
  const [investTxDefaultAccountId, setInvestTxDefaultAccountId] = useState<string | undefined>();

  // Refresh trigger counter to signal children views to reload
  const [refreshKey, setRefreshKey] = useState(0);
  const triggerRefresh = () => setRefreshKey((prev) => prev + 1);

  const handleNavigate = (targetView: NavView | string) => {
    const canonical = normalizeNavView(targetView);
    setCurrentView(canonical);
    setIsSidebarOpen(false);

    const container = document.getElementById('main-scroll-container');
    if (container) {
      container.scrollTop = 0;
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-[#07080D] flex flex-col items-center justify-center text-slate-900 dark:text-white">
        <Loader2 className="w-8 h-8 animate-spin text-violet-500 mb-3" />
        <p className="text-sm font-medium text-slate-500 dark:text-slate-400">Loading Wealth OS...</p>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <AuthScreen />;
  }

  const openNewTransaction = (defaultType: TransactionType = 'EXPENSE') => {
    setTxModalType(defaultType);
    setIsTxModalOpen(true);
  };

  const openNewInvestTransaction = (type: InvestmentTransactionType = 'BUY', accountId?: string) => {
    setInvestTxDefaultType(type);
    setInvestTxDefaultAccountId(accountId);
    setIsInvestTxModalOpen(true);
  };

  return (
    <>
      <MainLayout
        currentView={currentView}
        currentViewTitle={getViewTitle(currentView)}
        isSidebarOpen={isSidebarOpen}
        onToggleSidebar={() => setIsSidebarOpen(!isSidebarOpen)}
        onCloseSidebar={() => setIsSidebarOpen(false)}
        onOpenSidebar={() => setIsSidebarOpen(true)}
        onSelectView={handleNavigate}
        onOpenNewTransaction={openNewTransaction}
      >
        <AppRoutes
          currentView={currentView}
          refreshKey={refreshKey}
          onNavigate={handleNavigate}
          onTriggerRefresh={triggerRefresh}
          onOpenTransactionModal={openNewTransaction}
          onOpenAccountModal={() => setIsAccountModalOpen(true)}
          onOpenAssetModal={() => setIsAssetModalOpen(true)}
          onOpenLiabilityModal={() => setIsLiabilityModalOpen(true)}
          onOpenInvestAccountModal={() => setIsInvestAccountModalOpen(true)}
          onOpenInvestTransactionModal={openNewInvestTransaction}
        />
      </MainLayout>

      {/* Global Action Modals */}
      <TransactionModal
        isOpen={isTxModalOpen}
        onClose={() => setIsTxModalOpen(false)}
        onSuccess={triggerRefresh}
        defaultType={txModalType}
      />

      <AccountModal
        isOpen={isAccountModalOpen}
        onClose={() => setIsAccountModalOpen(false)}
        onSuccess={triggerRefresh}
      />

      <AssetModal
        isOpen={isAssetModalOpen}
        onClose={() => setIsAssetModalOpen(false)}
        onSuccess={triggerRefresh}
      />

      <LiabilityModal
        isOpen={isLiabilityModalOpen}
        onClose={() => setIsLiabilityModalOpen(false)}
        onSuccess={triggerRefresh}
      />

      <InvestmentAccountModal
        isOpen={isInvestAccountModalOpen}
        onClose={() => setIsInvestAccountModalOpen(false)}
        onSuccess={triggerRefresh}
      />

      <InvestmentTransactionModal
        isOpen={isInvestTxModalOpen}
        onClose={() => setIsInvestTxModalOpen(false)}
        onSuccess={triggerRefresh}
        defaultType={investTxDefaultType}
        defaultInvestmentAccountId={investTxDefaultAccountId}
      />
    </>
  );
};

export function App() {
  return (
    <ThemeProvider>
      <ToastProvider>
        <AuthProvider>
          <MainAppContent />
        </AuthProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}

export default App;

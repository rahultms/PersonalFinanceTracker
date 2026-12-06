import React, { useState } from 'react';
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react';
import { ThemeProvider } from '../context/ThemeContext.tsx';
import { AuthProvider, useAuth, type AuthInitStatus } from '../context/AuthContext.tsx';
import { ToastProvider } from '../components/common/Toast.tsx';
import { Button } from '../components/common/Button.tsx';
import { MainLayout } from '../components/layout/MainLayout.tsx';
import { AuthScreen } from '../features/auth/pages/AuthScreen.tsx';
import { AppRoutes } from './AppRoutes.tsx';
import { NavView, normalizeNavView, getViewTitle } from './routes/routeConfig.ts';
import { getSafeErrorMessage } from '../utils/runtimeEnv.ts';

// Global Modals
import { TransactionModal } from '../features/transactions/components/TransactionModal.tsx';
import { AccountModal } from '../features/accounts/components/AccountModal.tsx';
import { AssetModal } from '../features/assets/components/AssetModal.tsx';
import { LiabilityModal } from '../features/liabilities/components/LiabilityModal.tsx';
import { InvestmentAccountModal } from '../features/investments/components/InvestmentAccountModal.tsx';
import { InvestmentTransactionModal } from '../features/investments/components/InvestmentTransactionModal.tsx';
import { TransactionType, InvestmentTransactionType } from '../types/index.ts';

export { normalizeNavView };

export interface AuthInitErrorScreenProps {
  message: string;
  onRetry: () => void;
  isRetrying?: boolean;
}

export type AppAuthGateView = 'loading' | 'error' | 'unauthenticated' | 'authenticated';

export function resolveAuthGateView(params: {
  isLoading: boolean;
  isAuthenticated: boolean;
  authInitStatus: AuthInitStatus;
  authInitError: string | null;
}): AppAuthGateView {
  if (params.isLoading || params.authInitStatus === 'loading') {
    return 'loading';
  }
  if (params.authInitStatus === 'error' || params.authInitError !== null) {
    return 'error';
  }
  if (!params.isAuthenticated || params.authInitStatus !== 'authenticated') {
    return 'unauthenticated';
  }
  return 'authenticated';
}

export function resolveSafeAuthInitMessage(message: unknown): string {
  const timeoutMessage = getSafeErrorMessage('auth_init_timeout');
  const genericInitMessage = getSafeErrorMessage('auth_init');
  if (message === timeoutMessage) {
    return timeoutMessage;
  }
  return genericInitMessage;
}

export const AuthInitErrorScreen: React.FC<AuthInitErrorScreenProps> = ({
  message,
  onRetry,
  isRetrying = false,
}) => {
  const safeMessage = resolveSafeAuthInitMessage(message);

  return (
    <div
      role="alert"
      aria-live="assertive"
      className="min-h-screen bg-slate-50 dark:bg-[#07080D] flex flex-col justify-center items-center p-4 sm:p-6 relative overflow-hidden text-slate-900 dark:text-white"
    >
      <div className="absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[500px] h-[500px] bg-violet-600/10 rounded-full blur-3xl pointer-events-none" />
      <div className="relative w-full max-w-md bg-white dark:bg-[#0F1118] border border-slate-200/90 dark:border-white/[0.08] rounded-3xl p-6 sm:p-8 shadow-xl shadow-slate-900/5 dark:shadow-[0_20px_40px_-12px_rgba(0,0,0,0.8)] backdrop-blur-xl text-center">
        <div className="w-12 h-12 rounded-2xl bg-rose-100 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 flex items-center justify-center mx-auto mb-4 text-rose-600 dark:text-rose-400">
          <AlertTriangle className="w-6 h-6" aria-hidden="true" />
        </div>
        <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
          Unable to Verify Session
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-2 leading-relaxed">
          {safeMessage}
        </p>
        <div className="mt-6">
          <Button
            type="button"
            variant="primary"
            size="lg"
            onClick={onRetry}
            disabled={isRetrying}
            isLoading={isRetrying}
            leftIcon={<RefreshCw className="w-4 h-4" />}
            className="w-full"
          >
            Retry
          </Button>
        </div>
      </div>
    </div>
  );
};

const MainAppContent: React.FC = () => {
  const { isAuthenticated, isLoading, authInitStatus, authInitError, retryAuthInit } = useAuth();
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

  const gateView = resolveAuthGateView({
    isLoading,
    isAuthenticated,
    authInitStatus,
    authInitError,
  });

  if (gateView === 'loading') {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-[#07080D] flex flex-col items-center justify-center text-slate-900 dark:text-white">
        <Loader2 className="w-8 h-8 animate-spin text-violet-500 mb-3" />
        <p className="text-sm font-medium text-slate-500 dark:text-slate-400">Loading Wealth OS...</p>
      </div>
    );
  }

  if (gateView === 'error') {
    return (
      <AuthInitErrorScreen
        message={authInitError ?? getSafeErrorMessage('auth_init')}
        onRetry={() => {
          void retryAuthInit();
        }}
      />
    );
  }

  if (gateView === 'unauthenticated') {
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

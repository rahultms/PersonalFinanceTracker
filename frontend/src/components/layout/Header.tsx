import React from 'react';
import { useAuth, type LogoutResult } from '../../context/AuthContext.tsx';
import { Button } from '../common/Button.tsx';
import { useOptionalToast } from '../common/Toast.tsx';
import { NotificationBell } from '../../features/notifications/components/NotificationBell.tsx';
import { ThemeSwitcher } from '../common/ThemeSwitcher.tsx';
import {
  Menu,
  LogOut,
  Plus,
} from 'lucide-react';

export const LOGOUT_FAILURE_TOAST_MESSAGE =
  'Could not invalidate your server session, but local authentication state was cleared.';

export async function handleSignOutAction(params: {
  inFlightRef: { current: boolean };
  setIsLoggingOut?: (loading: boolean) => void;
  closeMenu?: () => void;
  logout: () => Promise<LogoutResult>;
  onErrorToast?: (message: string) => void;
}): Promise<LogoutResult | null> {
  if (params.inFlightRef.current) {
    return null;
  }

  params.inFlightRef.current = true;
  params.setIsLoggingOut?.(true);

  try {
    const result = await params.logout();
    if (!result.success) {
      params.onErrorToast?.(LOGOUT_FAILURE_TOAST_MESSAGE);
    }
    params.closeMenu?.();
    return result;
  } finally {
    params.inFlightRef.current = false;
    params.setIsLoggingOut?.(false);
  }
}

interface HeaderProps {
  onToggleSidebar: () => void;
  onOpenNewTransaction: (defaultType?: 'INCOME' | 'EXPENSE' | 'TRANSFER') => void;
  currentViewTitle: string;
}

export const Header: React.FC<HeaderProps> = ({
  onToggleSidebar,
  onOpenNewTransaction,
  currentViewTitle,
}) => {
  const { user, logout } = useAuth();
  const toast = useOptionalToast();
  const [isUserMenuOpen, setIsUserMenuOpen] = React.useState(false);
  const [isLoggingOut, setIsLoggingOut] = React.useState(false);
  const logoutInFlightRef = React.useRef(false);

  const onSignOutClick = async () => {
    await handleSignOutAction({
      inFlightRef: logoutInFlightRef,
      setIsLoggingOut,
      closeMenu: () => setIsUserMenuOpen(false),
      logout,
      onErrorToast: toast?.error,
    });
  };

  return (
    <header className="sticky top-0 z-30 flex items-center justify-between h-16 px-4 sm:px-6 bg-white/90 dark:bg-[#07080D]/90 backdrop-blur-xl border-b border-slate-200 dark:border-white/[0.07] text-slate-900 dark:text-white">
      {/* Left: Mobile menu toggle & View Title */}
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onToggleSidebar}
          className="lg:hidden p-2 rounded-[4px] text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/[0.06] transition-colors cursor-pointer min-h-[44px] min-w-[44px] flex items-center justify-center"
          aria-label="Toggle navigation menu"
        >
          <Menu className="w-5 h-5" />
        </button>
        <div className="flex items-center gap-2.5">
          <h1 className="text-base sm:text-lg font-semibold tracking-tight text-slate-900 dark:text-white capitalize">
            {currentViewTitle}
          </h1>
          <span
            className="hidden sm:inline-flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-0.5 rounded-[4px] bg-violet-50 text-violet-700 border border-violet-200 dark:bg-violet-500/10 dark:text-violet-300 dark:border-violet-500/20 select-none"
            title="Market data synchronized daily with official closing prices and AMFI mutual fund NAVs"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-violet-500" />
            Daily Sync
          </span>
        </div>
      </div>

      {/* Right: Quick Actions & User Menu */}
      <div className="flex items-center gap-2 sm:gap-3">
        {/* Quick Add Transaction Button */}
        <Button
          onClick={() => onOpenNewTransaction('EXPENSE')}
          size="sm"
          variant="primary"
          leftIcon={<Plus className="w-4 h-4" />}
          className="hidden sm:inline-flex shadow-md shadow-violet-600/20"
        >
          Add Transaction
        </Button>

        {/* Theme Switcher */}
        <ThemeSwitcher className="hidden sm:flex" variant="segmented" />
        <ThemeSwitcher className="sm:hidden" variant="dropdown" />

        {/* Notifications Bell */}
        <NotificationBell />

        {/* User Profile Menu */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setIsUserMenuOpen(!isUserMenuOpen)}
            className="flex items-center gap-2.5 p-1.5 sm:px-3 sm:py-1.5 rounded-[4px] bg-white border border-slate-200 hover:border-violet-500/40 hover:bg-slate-50 dark:bg-[#0F1118] dark:border-white/[0.08] dark:hover:bg-[#151824] transition-all cursor-pointer min-h-[40px]"
          >
            <div className="w-7 h-7 rounded-[4px] bg-gradient-to-tr from-[#5B3BFF] to-[#7452FF] border border-violet-400/40 flex items-center justify-center text-white text-xs font-bold shadow-xs">
              {user?.name ? user.name.charAt(0).toUpperCase() : 'U'}
            </div>
            <span className="hidden md:inline-block text-xs font-medium text-slate-800 dark:text-slate-200 max-w-[120px] truncate">
              {user?.name || 'User'}
            </span>
          </button>

          {isUserMenuOpen && (
            <>
              <div
                className="fixed inset-0 z-40"
                onClick={() => setIsUserMenuOpen(false)}
              />
              <div className="absolute right-0 mt-2 w-56 rounded-[4px] bg-white border border-slate-200 dark:bg-[#0F1118] dark:border-white/[0.1] shadow-2xl p-2 z-50 animate-in fade-in zoom-in-95 duration-150">
                <div className="px-3 py-2.5 border-b border-slate-100 dark:border-white/[0.07] mb-1">
                  <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">{user?.name}</p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{user?.email}</p>
                  <div className="mt-1.5 flex items-center gap-1.5">
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded-[4px] bg-slate-100 text-slate-700 border border-slate-200 dark:bg-[#161926] dark:text-slate-300 dark:border-white/[0.05]">
                      Currency: {user?.currency || 'INR'}
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={isLoggingOut}
                  onClick={onSignOutClick}
                  className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-500/10 disabled:opacity-50 disabled:cursor-not-allowed rounded-[4px] transition-colors text-left cursor-pointer min-h-[36px]"
                >
                  <LogOut className="w-4 h-4" />
                  <span>{isLoggingOut ? 'Signing Out...' : 'Sign Out'}</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </header>
  );
};

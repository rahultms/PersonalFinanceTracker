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

function getUserInitials(name?: string | null): string {
  const trimmed = (name || '').trim();
  if (!trimmed) return 'U';
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0].charAt(0)}${parts[parts.length - 1].charAt(0)}`.toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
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
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onToggleSidebar}
          className="lg:hidden p-2 rounded-[4px] text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/[0.06] transition-colors cursor-pointer min-h-[44px] min-w-[44px] flex items-center justify-center shrink-0"
          aria-label="Toggle navigation menu"
        >
          <Menu className="w-5 h-5" />
        </button>
        <div className="flex items-center gap-3 min-w-0">
          <h1 className="font-display text-[17px] sm:text-[18px] font-bold tracking-tight text-slate-900 dark:text-white capitalize truncate">
            {currentViewTitle}
          </h1>
          <span
            className="hidden sm:inline-flex items-center text-[11px] font-semibold leading-none px-2.5 py-1 rounded-[4px] bg-violet-50 text-violet-700 border border-violet-200 dark:bg-violet-500/10 dark:text-violet-300 dark:border-violet-500/20 select-none whitespace-nowrap shrink-0"
            title="Market data synchronized daily with official closing prices and AMFI mutual fund NAVs"
          >
            Daily Sync
          </span>
        </div>
      </div>

      {/* Right: Quick Actions & User Menu */}
      <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
        {/* Quick Add Transaction Button */}
        <Button
          onClick={() => onOpenNewTransaction('EXPENSE')}
          size="sm"
          variant="primary"
          leftIcon={<Plus className="w-4 h-4 stroke-[2.25]" />}
          className="hidden sm:inline-flex h-9 px-4 text-[13px] font-semibold shadow-xs shadow-violet-600/25 whitespace-nowrap"
        >
          Add Transaction
        </Button>

        {/* Compact Theme Switcher */}
        <ThemeSwitcher variant="dropdown" />

        {/* Notifications Bell */}
        <NotificationBell />

        {/* User Profile Menu */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setIsUserMenuOpen(!isUserMenuOpen)}
            className="flex items-center gap-2 h-9 pl-1.5 pr-1.5 md:pr-3 rounded-[4px] bg-[#F8F9FB] border border-slate-200/80 hover:border-violet-400/50 hover:bg-slate-100 dark:bg-[#141724] dark:border-white/[0.08] dark:hover:bg-[#1C2032] transition-colors cursor-pointer shrink-0"
          >
            <div className="w-6 h-6 rounded-[4px] bg-[#5B3BFF] flex items-center justify-center text-white text-[11px] font-bold tracking-tight shrink-0">
              {getUserInitials(user?.name)}
            </div>
            <span className="hidden md:inline-block text-[13px] font-semibold text-slate-900 dark:text-slate-100 max-w-[120px] truncate">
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

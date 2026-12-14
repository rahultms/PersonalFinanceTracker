import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Bell,
  CheckCheck,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Check,
  RefreshCw,
} from 'lucide-react';
import { api } from '../../../services/api.ts';
import { AppNotification } from '../../../types/index.ts';
import { Card } from '../../../components/common/Card.tsx';

function formatRelativeTime(dateString: string): string {
  try {
    const date = new Date(dateString);
    const now = new Date();
    const diffSeconds = Math.floor((now.getTime() - date.getTime()) / 1000);

    if (diffSeconds < 60) return 'Just now';
    if (diffSeconds < 3600) return `${Math.floor(diffSeconds / 60)}m ago`;
    if (diffSeconds < 86400) return `${Math.floor(diffSeconds / 3600)}h ago`;
    if (diffSeconds < 172800) return 'Yesterday';
    return date.toLocaleDateString('en-IN', {
      month: 'short',
      day: 'numeric',
      year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
    });
  } catch {
    return dateString;
  }
}

export interface NotificationBellProps {
  initialUnreadCount?: number;
  initialNotifications?: AppNotification[];
  initialOpen?: boolean;
}

export const NotificationBell: React.FC<NotificationBellProps> = ({
  initialUnreadCount = 0,
  initialNotifications = [],
  initialOpen = false,
}) => {
  const [isOpen, setIsOpen] = useState(initialOpen);
  const [notifications, setNotifications] = useState<AppNotification[]>(initialNotifications);
  const [unreadCount, setUnreadCount] = useState<number>(initialUnreadCount);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isMarkingAll, setIsMarkingAll] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const panelRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  // Fetch unread count periodically and on mount
  const fetchUnreadCount = useCallback(async () => {
    try {
      const res = await api.notifications.getUnreadCount();
      if (res && typeof res.unreadCount === 'number') {
        setUnreadCount(res.unreadCount);
      }
    } catch {
      // Ignore background badge fetch errors
    }
  }, []);

  // Fetch recent notifications when opened
  const fetchNotifications = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.notifications.list({ limit: 20 });
      if (res && Array.isArray(res.items)) {
        setNotifications(res.items);
        setUnreadCount(res.unreadCount);
      }
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : 'Failed to connect';
      setError(errorMsg);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchUnreadCount();
    // Poll unread count every 30 seconds
    const interval = setInterval(fetchUnreadCount, 30000);
    return () => clearInterval(interval);
  }, [fetchUnreadCount]);

  useEffect(() => {
    if (isOpen) {
      fetchNotifications();
    }
  }, [isOpen, fetchNotifications]);

  // Handle keyboard Escape and outside clicks
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
        buttonRef.current?.focus();
      }
    };

    const handleClickOutside = (e: MouseEvent) => {
      if (
        panelRef.current &&
        !panelRef.current.contains(e.target as Node) &&
        buttonRef.current &&
        !buttonRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen]);

  const toggleDropdown = () => {
    setIsOpen((prev) => !prev);
  };

  const handleMarkOne = async (e: React.MouseEvent, id: string, currentReadStatus: boolean) => {
    e.stopPropagation();
    try {
      // Optimistic update
      const newReadStatus = !currentReadStatus;
      setNotifications((prev) =>
        prev.map((n) => (n.id === id ? { ...n, isRead: newReadStatus } : n))
      );
      setUnreadCount((prev) => Math.max(0, prev + (newReadStatus ? -1 : 1)));

      await api.notifications.markAsRead(id, newReadStatus);
    } catch (err) {
      // Revert on error
      fetchNotifications();
    }
  };

  const handleMarkAllRead = async () => {
    if (unreadCount === 0 || isMarkingAll) return;
    setIsMarkingAll(true);
    try {
      // Optimistic update
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
      setUnreadCount(0);

      await api.notifications.markAllAsRead();
    } catch (err) {
      fetchNotifications();
    } finally {
      setIsMarkingAll(false);
    }
  };

  return (
    <div className="relative">
      {/* Trigger Button */}
      <button
        ref={buttonRef}
        type="button"
        id="notification-bell-btn"
        onClick={toggleDropdown}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        aria-label={
          unreadCount > 0
            ? `Notifications (${unreadCount} unread)`
            : 'Notifications'
        }
        className={`relative w-9 h-9 rounded-[4px] border transition-colors cursor-pointer flex items-center justify-center shrink-0 ${
          isOpen
            ? 'bg-violet-50 border-violet-300 text-[#5B3BFF] dark:bg-[#151824] dark:border-violet-500/50 dark:text-white'
            : 'bg-[#F4F5F8] border-slate-200/80 text-slate-900 hover:bg-slate-200/75 dark:bg-[#141724] dark:border-white/[0.08] dark:text-slate-200 dark:hover:text-white dark:hover:bg-[#1C2032]'
        }`}
      >
        <Bell className="w-[17px] h-[17px] fill-current" />
        {unreadCount > 0 && (
          <span
            id="notification-unread-badge"
            className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-[4px] bg-[#5B3BFF] text-white text-[10px] font-bold flex items-center justify-center border-2 border-white dark:border-[#07080D] shadow-sm animate-in zoom-in-50 duration-150"
          >
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {/* Popover Panel */}
      {isOpen && (
        <div
          ref={panelRef}
          className="fixed inset-x-4 top-[68px] sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-96 sm:max-w-sm z-50"
        >
          <Card
            variant="elevated"
            padding="none"
            radius="2xl"
            role="dialog"
            aria-label="Notification panel"
            className="shadow-2xl overflow-hidden flex flex-col max-h-[80vh] sm:max-h-[500px]"
          >
          {/* Header */}
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200/80 dark:border-white/[0.07] bg-slate-50/90 dark:bg-[#141724]/80">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Notifications</h2>
              {unreadCount > 0 && (
                <span className="text-[11px] font-medium px-2 py-0.5 rounded-[4px] bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300 border border-violet-200 dark:border-violet-500/30">
                  {unreadCount} new
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {unreadCount > 0 && (
                <button
                  type="button"
                  id="mark-all-read-btn"
                  onClick={handleMarkAllRead}
                  disabled={isMarkingAll}
                  className="inline-flex flex-row items-center justify-center gap-1 whitespace-nowrap text-xs text-violet-600 hover:text-violet-700 hover:bg-violet-50 dark:text-violet-400 dark:hover:text-violet-300 dark:hover:bg-white/[0.05] transition-colors px-2 py-1 rounded-[4px] disabled:opacity-50 cursor-pointer"
                  title="Mark all notifications as read"
                >
                  <CheckCheck className="w-3.5 h-3.5 shrink-0" />
                  <span>Mark all read</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => fetchNotifications()}
                className="inline-flex items-center justify-center w-7 h-7 rounded-[4px] text-slate-500 hover:text-slate-900 hover:bg-slate-200/60 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-white/[0.05] transition-colors cursor-pointer"
                title="Refresh notifications"
                aria-label="Refresh notifications"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          {/* List Content */}
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-white/[0.05] p-1.5">
            {isLoading && notifications.length === 0 ? (
              <div className="py-12 flex flex-col items-center justify-center text-slate-500 dark:text-slate-400 gap-2">
                <Loader2 className="w-6 h-6 animate-spin text-violet-600 dark:text-violet-400" />
                <p className="text-xs">Loading notifications...</p>
              </div>
            ) : error && notifications.length === 0 ? (
              <div className="py-10 px-4 text-center">
                <p className="text-xs text-rose-600 dark:text-rose-400 mb-2">{error}</p>
                <button
                  type="button"
                  onClick={() => fetchNotifications()}
                  className="inline-flex flex-row items-center justify-center gap-1 whitespace-nowrap text-xs text-violet-600 dark:text-violet-400 hover:underline cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3 shrink-0" />
                  <span>Try again</span>
                </button>
              </div>
            ) : notifications.length === 0 ? (
              <div
                id="notifications-empty-state"
                className="py-12 px-4 flex flex-col items-center justify-center text-center"
              >
                <div className="w-10 h-10 rounded-[4px] bg-slate-100 border border-slate-200 dark:bg-[#151824] dark:border-white/[0.08] flex items-center justify-center text-slate-500 dark:text-slate-400 mb-3">
                  <Bell className="w-5 h-5 opacity-70" />
                </div>
                <p className="text-xs font-medium text-slate-800 dark:text-slate-200">No notifications yet</p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 max-w-[220px]">
                  SIP execution confirmations and installment status alerts will appear here.
                </p>
              </div>
            ) : (
              notifications.map((notif) => {
                const isFailed = notif.type === 'SIP_FAILED';
                const isSuccess = notif.type === 'SIP_EXECUTED';

                return (
                  <div
                    key={notif.id}
                    id={`notification-item-${notif.id}`}
                    onClick={(e) => handleMarkOne(e, notif.id, notif.isRead)}
                    className={`group relative p-3 rounded-[4px] transition-all cursor-pointer flex gap-3 items-start ${
                      !notif.isRead
                        ? 'bg-violet-50/70 border border-violet-200 dark:bg-violet-500/[0.07] dark:border-violet-500/20'
                        : 'hover:bg-slate-50 dark:hover:bg-white/[0.03] border border-transparent'
                    }`}
                  >
                    {/* Event Icon */}
                    <div
                      className={`w-8 h-8 rounded-[4px] flex-shrink-0 flex items-center justify-center border mt-0.5 ${
                        isFailed
                          ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/10 dark:border-amber-500/25 dark:text-amber-400'
                          : isSuccess
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:border-emerald-500/25 dark:text-emerald-400'
                          : 'bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-500/10 dark:border-violet-500/25 dark:text-violet-400'
                      }`}
                    >
                      {isFailed ? (
                        <AlertTriangle className="w-4 h-4" />
                      ) : (
                        <CheckCircle2 className="w-4 h-4" />
                      )}
                    </div>

                    {/* Content */}
                    <div className="flex-1 min-w-0 pr-1">
                      <div className="flex items-center justify-between gap-1 mb-0.5">
                        <h4 className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          {notif.title}
                        </h4>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400 flex-shrink-0 whitespace-nowrap">
                          {formatRelativeTime(notif.createdAt)}
                        </span>
                      </div>

                      <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed break-words">
                        {notif.message}
                      </p>

                      {/* Unread indicator dot */}
                      {!notif.isRead && (
                        <div className="mt-1.5 flex items-center gap-1.5">
                          <span className="w-1.5 h-1.5 rounded-full bg-violet-600 dark:bg-violet-400" />
                          <span className="text-[10px] text-violet-700 dark:text-violet-300 font-medium">Unread</span>
                        </div>
                      )}
                    </div>

                    {/* Toggle Read Action Button */}
                    <button
                      type="button"
                      onClick={(e) => handleMarkOne(e, notif.id, notif.isRead)}
                      className={`inline-flex items-center justify-center w-7 h-7 rounded-[4px] transition-colors flex-shrink-0 opacity-70 hover:opacity-100 cursor-pointer ${
                        notif.isRead
                          ? 'text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-white/[0.05]'
                          : 'text-violet-600 hover:text-violet-700 hover:bg-violet-100 dark:text-violet-400 dark:hover:text-white dark:hover:bg-violet-500/20'
                      }`}
                      title={notif.isRead ? 'Mark as unread' : 'Mark as read'}
                      aria-label={notif.isRead ? 'Mark as unread' : 'Mark as read'}
                    >
                      {notif.isRead ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : (
                        <span className="w-2 h-2 rounded-full bg-violet-600 dark:bg-violet-400 block" />
                      )}
                    </button>
                  </div>
                );
              })
            )}
          </div>
          </Card>
        </div>
      )}
    </div>
  );
};

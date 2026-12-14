import React, { useState, useEffect } from 'react';
import { InvestmentAccount } from '../../../types/index.ts';
import { Button } from '../../../components/common/Button.tsx';
import { Card } from '../../../components/common/Card.tsx';
import { PageHeroBanner } from '../../../components/common/PageHeroBanner.tsx';
import { EmptyState } from '../../../components/common/EmptyState.tsx';
import { ConfirmationModal } from '../../../components/common/ConfirmationModal.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { api } from '../../../services/api.ts';
import { formatCurrency, maskIdentifier } from '../../../utils/formatters.ts';
import { InvestmentAccountModal } from '../components/InvestmentAccountModal.tsx';
import {
  Landmark,
  Plus,
  Edit2,
  Archive,
  Layers,
  Loader2,
  AlertCircle,
  RefreshCw,
  Building2,
  Eye,
  EyeOff,
} from 'lucide-react';

interface InvestmentAccountsViewProps {
  onOpenNewTransaction?: (accountId?: string) => void;
}

export const InvestmentAccountsView: React.FC<InvestmentAccountsViewProps> = ({
  onOpenNewTransaction,
}) => {
  const [accounts, setAccounts] = useState<InvestmentAccount[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [unmaskedAccountIds, setUnmaskedAccountIds] = useState<Set<string>>(new Set());

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [accountToEdit, setAccountToEdit] = useState<InvestmentAccount | null>(null);
  const [accountToArchive, setAccountToArchive] = useState<InvestmentAccount | null>(null);
  const [isArchiving, setIsArchiving] = useState(false);

  const { success, error } = useToast();

  const toggleMask = (id: string) => {
    setUnmaskedAccountIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const loadAccounts = async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const data = await api.investments.getAccounts(true);
      setAccounts(data || []);
    } catch (err: any) {
      const msg = err.message || 'Failed to load investment accounts';
      setErrorMsg(msg);
      error(msg);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadAccounts();
  }, []);

  const handleOpenCreate = () => {
    setAccountToEdit(null);
    setIsModalOpen(true);
  };

  const handleOpenEdit = (acc: InvestmentAccount) => {
    setAccountToEdit(acc);
    setIsModalOpen(true);
  };

  const handleRequestArchive = (acc: InvestmentAccount) => {
    setAccountToArchive(acc);
  };

  const handleConfirmArchive = async () => {
    if (!accountToArchive || isArchiving) return;
    setIsArchiving(true);
    try {
      await api.investments.archiveAccount(accountToArchive.id);
      success(`Investment account "${accountToArchive.name}" archived`);
      setAccountToArchive(null);
      await loadAccounts();
    } catch (err: any) {
      error(err.message || 'Failed to archive account');
    } finally {
      setIsArchiving(false);
    }
  };

  const handleReactivate = async (acc: InvestmentAccount) => {
    try {
      await api.investments.updateAccount(acc.id, { isActive: true });
      success(`Investment account "${acc.name}" reactivated`);
      loadAccounts();
    } catch (err: any) {
      error(err.message || 'Failed to reactivate account');
    }
  };

  const archivedCount = accounts.filter((a) => !a.isActive).length;
  const filteredAccounts = accounts.filter((a) => (showArchived ? true : a.isActive));

  const getAccountTypeLabel = (type: string) => {
    switch (type) {
      case 'BROKER':
        return 'Brokerage & Demat';
      case 'MUTUAL_FUND_PLATFORM':
        return 'Mutual Fund Portal';
      case 'BANK':
        return 'Banking Depository';
      default:
        return 'Investment Platform';
    }
  };

  if (isLoading) {
    return (
      <div className="py-20 flex flex-col items-center justify-center text-slate-400">
        <Loader2 className="w-8 h-8 animate-spin text-violet-500 mb-3" />
        <p className="text-sm font-medium">Loading investment accounts...</p>
      </div>
    );
  }

  if (errorMsg && accounts.length === 0) {
    return (
      <Card variant="error" padding="lg" radius="2xl" className="p-8 text-center space-y-4 max-w-xl mx-auto my-8">
        <AlertCircle className="w-10 h-10 text-rose-500 dark:text-rose-400 mx-auto" />
        <h3 className="text-base font-semibold text-slate-900 dark:text-white">Error loading investment accounts</h3>
        <p className="text-xs text-rose-700 dark:text-rose-300">{errorMsg}</p>
        <Button
          onClick={loadAccounts}
          variant="outline"
          size="sm"
          leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
        >
          Try Again
        </Button>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top Controls */}
      <PageHeroBanner
        kicker="Depository & Brokerage Hubs"
        title="Investment Accounts"
        subtitle="Brokerages, mutual fund portals, and depository hubs holding your assets."
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              role="switch"
              aria-checked={showArchived}
              aria-label="Show Archived investment accounts"
              onClick={() => setShowArchived((prev) => !prev)}
              className="inline-flex items-center gap-2.5 text-xs font-semibold text-white bg-[#2E1694]/40 hover:bg-[#2E1694]/55 border border-white/15 px-3.5 py-2 rounded-[4px] backdrop-blur-sm cursor-pointer select-none transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
            >
              <Archive className="w-3.5 h-3.5 text-white/85 shrink-0" />
              <span>Show Archived</span>
              <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-[3px] bg-white/15 text-[11px] font-bold font-mono-num text-white/95 leading-none">
                {archivedCount}
              </span>
              <span
                aria-hidden="true"
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors duration-200 ${
                  showArchived ? 'bg-[#34D399]' : 'bg-white/25'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform duration-200 ${
                    showArchived ? 'translate-x-[18px]' : 'translate-x-[3px]'
                  }`}
                />
              </span>
            </button>
            <Button
              variant="heroPrimary"
              size="sm"
              onClick={handleOpenCreate}
              leftIcon={<Plus className="w-4 h-4" />}
              className="px-4"
            >
              Add Investment Account
            </Button>
          </div>
        }
      />

      {/* Account Grid / Cards */}
      {filteredAccounts.length === 0 ? (
        <EmptyState
          icon={<Landmark className="w-7 h-7 text-violet-500 dark:text-violet-400" />}
          title="Start building your investment portfolio"
          description="Add your first investment account (e.g., Zerodha, Groww, Upstox, or Bank Depository) to track holdings and trades."
          actionLabel="Add Investment Account"
          onAction={handleOpenCreate}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {filteredAccounts.map((acc) => {
            const currentVal = parseFloat(acc.currentValue || '0');

            return (
              <Card
                key={acc.id}
                variant={acc.isActive ? 'interactive' : 'default'}
                disabled={!acc.isActive}
                padding="lg"
                radius="2xl"
                className="flex flex-col justify-between"
              >
                <div>
                  {/* Card Header: Platform icon, name & Status */}
                  <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-200/70 dark:border-white/[0.06]">
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="w-11 h-11 rounded-[4px] bg-[#ECE8FF] dark:bg-violet-500/15 flex items-center justify-center text-[#5B3BFF] dark:text-violet-400 shrink-0">
                        <Building2 className="w-5 h-5" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="font-display font-bold text-slate-950 dark:text-white text-base leading-snug tracking-tight truncate">
                          {acc.name}
                        </h3>
                        <div className="text-xs font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5 mt-0.5 truncate">
                          <span className="truncate">{acc.platform || 'Direct Depository'}</span>
                          <span aria-hidden="true">·</span>
                          <span className="truncate">{getAccountTypeLabel(acc.accountType)}</span>
                        </div>
                      </div>
                    </div>

                    <span
                      className={`inline-flex items-center px-2.5 py-1 rounded-[4px] text-[11px] font-bold leading-none whitespace-nowrap shrink-0 ${
                        acc.isActive
                          ? 'bg-[#E6F8EF] text-[#059669] dark:bg-emerald-500/15 dark:text-emerald-400'
                          : 'bg-slate-200/80 text-slate-600 dark:bg-white/[0.08] dark:text-slate-300'
                      }`}
                    >
                      {acc.isActive ? 'Active' : 'Archived'}
                    </span>
                  </div>

                  {/* Demat / Client ID tag if present */}
                  {acc.accountIdentifier && (
                    <div className="flex items-center gap-1.5 text-[11px] font-mono-num text-slate-600 dark:text-slate-400 bg-white dark:bg-white/[0.03] border border-slate-200/80 dark:border-white/[0.06] rounded-[4px] px-2.5 py-0.5 mt-4 w-fit">
                      <span>
                        ID:{' '}
                        {unmaskedAccountIds.has(acc.id)
                          ? acc.accountIdentifier
                          : maskIdentifier(acc.accountIdentifier)}
                      </span>
                      <button
                        type="button"
                        onClick={() => toggleMask(acc.id)}
                        className="inline-flex items-center justify-center w-6 h-6 rounded text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 transition-colors cursor-pointer"
                        title={unmaskedAccountIds.has(acc.id) ? 'Hide ID' : 'Show ID'}
                        aria-label={unmaskedAccountIds.has(acc.id) ? `Hide account ID for ${acc.name}` : `Show account ID for ${acc.name}`}
                      >
                        {unmaskedAccountIds.has(acc.id) ? (
                          <EyeOff className="w-3 h-3" />
                        ) : (
                          <Eye className="w-3 h-3" />
                        )}
                      </button>
                    </div>
                  )}

                  {/* Financial Stats */}
                  <div className="grid grid-cols-2 gap-4 pt-4 pb-6">
                    <div>
                      <span className="text-[10px] uppercase font-bold tracking-[0.06em] text-slate-500 dark:text-slate-400 block mb-1.5">
                        Current Value
                      </span>
                      <span className="font-mono-num font-extrabold text-slate-950 dark:text-white text-lg tracking-tight block">
                        {formatCurrency(currentVal, acc.currency)}
                      </span>
                    </div>

                    <div>
                      <span className="text-[10px] uppercase font-bold tracking-[0.06em] text-slate-500 dark:text-slate-400 block mb-1.5">
                        Positions
                      </span>
                      <span className="font-medium font-mono-num text-slate-700 dark:text-slate-200 text-[13px] flex items-center gap-1.5 mt-1">
                        <Layers className="w-4 h-4 text-[#0284C7] dark:text-cyan-400 shrink-0" />
                        {acc.holdingsCount || 0} holding{(acc.holdingsCount || 0) !== 1 ? 's' : ''}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Card Actions */}
                <div className="flex items-center justify-between gap-2 pt-1">
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => handleOpenEdit(acc)}
                      className="inline-flex flex-row items-center justify-center gap-1.5 whitespace-nowrap px-1.5 py-1 -ml-1.5 rounded-[4px] text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white hover:bg-slate-200/50 dark:hover:bg-white/[0.06] transition-colors cursor-pointer text-xs font-semibold"
                    >
                      <Edit2 className="w-3.5 h-3.5 shrink-0" />
                      <span>Edit</span>
                    </button>
                    {acc.isActive ? (
                      <button
                        type="button"
                        onClick={() => handleRequestArchive(acc)}
                        className="inline-flex flex-row items-center justify-center gap-1.5 whitespace-nowrap px-1.5 py-1 rounded-[4px] text-slate-700 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10 transition-colors cursor-pointer text-xs font-semibold"
                        title="Archive account"
                      >
                        <Archive className="w-3.5 h-3.5 shrink-0" />
                        <span>Archive</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleReactivate(acc)}
                        className="inline-flex flex-row items-center justify-center gap-1.5 whitespace-nowrap px-1.5 py-1 rounded-[4px] text-emerald-700 dark:text-emerald-400 hover:text-emerald-800 dark:hover:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-500/10 transition-colors cursor-pointer text-xs font-semibold"
                      >
                        <span>Reactivate</span>
                      </button>
                    )}
                  </div>

                  {acc.isActive && onOpenNewTransaction && (
                    <button
                      type="button"
                      onClick={() => onOpenNewTransaction(acc.id)}
                      className="inline-flex items-center gap-1 whitespace-nowrap px-2 py-1 -mr-2 rounded-[4px] text-xs font-bold text-[#5B3BFF] dark:text-violet-400 hover:text-[#4C2EE5] dark:hover:text-violet-300 hover:bg-[#ECE8FF]/70 dark:hover:bg-violet-500/10 transition-colors cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5 shrink-0" />
                      <span>Trade</span>
                    </button>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Account Creation & Edit Modal */}
      <InvestmentAccountModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSuccess={loadAccounts}
        accountToEdit={accountToEdit}
      />

      {/* Archive Confirmation Modal */}
      <ConfirmationModal
        isOpen={Boolean(accountToArchive)}
        onClose={() => {
          if (!isArchiving) setAccountToArchive(null);
        }}
        onConfirm={handleConfirmArchive}
        isLoading={isArchiving}
        actionType="ARCHIVE"
        title="Archive Investment Account?"
        message={
          accountToArchive
            ? `Archive "${accountToArchive.name}"? Historical trades and holdings will remain preserved in audit records.`
            : ''
        }
        confirmLabel="Archive Account"
      />
    </div>
  );
};

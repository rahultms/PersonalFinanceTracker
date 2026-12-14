import React, { useState, useEffect } from 'react';
import { InvestmentAccount } from '../../../types/index.ts';
import { Button } from '../../../components/common/Button.tsx';
import { Badge } from '../../../components/common/Badge.tsx';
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
            <label className="flex items-center gap-2 text-xs font-medium text-white/90 bg-[#0F1118]/30 border border-white/20 px-3 py-2 rounded-[4px] backdrop-blur-sm cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(e) => setShowArchived(e.target.checked)}
                className="rounded bg-white/10 border-white/30 text-[#5B3BFF] focus:ring-0 w-3.5 h-3.5"
              />
              Show Archived
            </label>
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
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredAccounts.map((acc) => {
            const currentVal = parseFloat(acc.currentValue || '0');
            const invVal = parseFloat(acc.investedAmount || '0');
            const pnl = currentVal - invVal;
            const isProfit = pnl >= 0;

            return (
              <Card
                key={acc.id}
                variant={acc.isActive ? 'interactive' : 'default'}
                disabled={!acc.isActive}
                padding="md"
                radius="2xl"
                className="flex flex-col justify-between"
              >
                <div>
                  {/* Card Header: Platform badge & Status */}
                  <div className="flex items-start justify-between gap-2 mb-3">
                    <div className="flex items-center gap-2.5">
                      <div className="w-10 h-10 rounded-[4px] bg-violet-50 dark:bg-violet-500/10 border border-violet-200/70 dark:border-violet-500/20 flex items-center justify-center text-violet-600 dark:text-violet-400 shrink-0">
                        <Building2 className="w-5 h-5" />
                      </div>
                      <div>
                        <h3 className="font-semibold text-slate-900 dark:text-white text-base leading-snug">{acc.name}</h3>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5 mt-0.5">
                          <span>{acc.platform || 'Direct Depository'}</span>
                          <span>•</span>
                          <span>{getAccountTypeLabel(acc.accountType)}</span>
                        </div>
                      </div>
                    </div>

                    <Badge variant={acc.isActive ? 'emerald' : 'slate'} size="sm">
                      {acc.isActive ? 'Active' : 'Archived'}
                    </Badge>
                  </div>

                  {/* Demat / Client ID tag if present */}
                  {acc.accountIdentifier && (
                    <div className="flex items-center gap-1.5 text-[10px] font-mono text-slate-600 dark:text-slate-400 bg-slate-100 dark:bg-white/[0.02] border border-slate-200 dark:border-white/[0.05] rounded-[4px] px-2 py-0.5 mb-3 w-fit">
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
                  <div className="grid grid-cols-2 gap-3 py-3 border-y border-slate-200/90 dark:border-white/[0.08] my-3">
                    <div>
                      <span className="text-[10px] uppercase font-semibold text-slate-500 dark:text-slate-400 block">
                        Current Value
                      </span>
                      <span className="font-mono font-bold text-slate-900 dark:text-white text-base">
                        {formatCurrency(currentVal, acc.currency)}
                      </span>
                    </div>

                    <div>
                      <span className="text-[10px] uppercase font-semibold text-slate-500 dark:text-slate-400 block">
                        Positions
                      </span>
                      <span className="font-mono font-medium text-slate-700 dark:text-slate-200 text-sm flex items-center gap-1.5 mt-0.5">
                        <Layers className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400" />
                        {acc.holdingsCount || 0} holding{(acc.holdingsCount || 0) !== 1 ? 's' : ''}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Card Actions */}
                <div className="flex items-center justify-between pt-2">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => handleOpenEdit(acc)}
                      className="inline-flex flex-row items-center justify-center gap-1.5 whitespace-nowrap px-2 py-1.5 rounded-[4px] text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/[0.06] transition-colors cursor-pointer text-xs"
                    >
                      <Edit2 className="w-3.5 h-3.5 shrink-0" />
                      <span>Edit</span>
                    </button>
                    {acc.isActive ? (
                      <button
                        type="button"
                        onClick={() => handleRequestArchive(acc)}
                        className="inline-flex flex-row items-center justify-center gap-1.5 whitespace-nowrap px-2 py-1.5 rounded-[4px] text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10 transition-colors cursor-pointer text-xs"
                        title="Archive account"
                      >
                        <Archive className="w-3.5 h-3.5 shrink-0" />
                        <span>Archive</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleReactivate(acc)}
                        className="inline-flex flex-row items-center justify-center gap-1.5 whitespace-nowrap px-2 py-1.5 rounded-[4px] text-slate-500 dark:text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-500/10 transition-colors cursor-pointer text-xs"
                      >
                        <span>Reactivate</span>
                      </button>
                    )}
                  </div>

                  {acc.isActive && onOpenNewTransaction && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => onOpenNewTransaction(acc.id)}
                      className="text-violet-600 dark:text-violet-400 hover:text-violet-700 dark:hover:text-violet-300 hover:bg-violet-50 dark:hover:bg-violet-500/10 text-xs py-1"
                    >
                      + Trade
                    </Button>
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

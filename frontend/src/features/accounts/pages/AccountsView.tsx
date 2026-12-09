import React, { useState, useEffect } from 'react';
import { Account, AccountType } from '../../../types/index.ts';
import { api } from '../../../services/api.ts';
import { formatCurrency } from '../../../utils/formatters.ts';
import { useAuth } from '../../../context/AuthContext.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Badge } from '../../../components/common/Badge.tsx';
import { Card } from '../../../components/common/Card.tsx';
import { EmptyState } from '../../../components/common/EmptyState.tsx';
import { ConfirmationModal } from '../../../components/common/ConfirmationModal.tsx';
import { AccountModal } from '../components/AccountModal.tsx';
import {
  Landmark,
  Wallet,
  CreditCard,
  Coins,
  Plus,
  Edit2,
  Trash2,
  RefreshCw,
} from 'lucide-react';

export const AccountsView: React.FC = () => {
  const { user } = useAuth();
  const { success, error: toastError } = useToast();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [accountToDelete, setAccountToDelete] = useState<Account | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const currency = user?.currency || 'INR';

  const loadAccounts = async () => {
    setIsLoading(true);
    try {
      const data = await api.accounts.getAll();
      setAccounts(data);
    } catch (err: any) {
      toastError(err.message || 'Failed to load accounts');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadAccounts();
  }, []);

  const handleEdit = (acc: Account) => {
    setEditingAccount(acc);
    setIsModalOpen(true);
  };

  const handleAddNew = () => {
    setEditingAccount(null);
    setIsModalOpen(true);
  };

  const handleRequestDelete = (acc: Account) => {
    setAccountToDelete(acc);
  };

  const handleConfirmDelete = async () => {
    if (!accountToDelete || isDeleting) return;
    setIsDeleting(true);
    try {
      const res = await api.accounts.delete(accountToDelete.id);
      success(res?.message || 'Account deleted successfully');
      setAccountToDelete(null);
      await loadAccounts();
    } catch (err: any) {
      toastError(err.message || 'Failed to delete account');
    } finally {
      setIsDeleting(false);
    }
  };

  const handleToggleActive = async (acc: Account) => {
    try {
      await api.accounts.update(acc.id, { isActive: !acc.isActive });
      success(`Account marked as ${!acc.isActive ? 'active' : 'inactive'}`);
      loadAccounts();
    } catch (err: any) {
      toastError(err.message || 'Failed to update status');
    }
  };

  const handleReconcile = async (acc: Account) => {
    try {
      const updated = await api.accounts.reconcile(acc.id);
      success(`Reconciled "${acc.name}". Current balance synced to ledger: ${formatCurrency(updated.currentBalance, acc.currency || currency)}`);
      loadAccounts();
    } catch (err: any) {
      toastError(err.message || 'Failed to reconcile balance');
    }
  };

  const getAccountIcon = (type: AccountType) => {
    switch (type) {
      case 'BANK':
        return <Landmark className="w-5 h-5 text-violet-600 dark:text-violet-400" />;
      case 'CASH':
        return <Coins className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />;
      case 'CREDIT_CARD':
        return <CreditCard className="w-5 h-5 text-rose-600 dark:text-rose-400" />;
      case 'WALLET':
        return <Wallet className="w-5 h-5 text-cyan-600 dark:text-cyan-400" />;
      default:
        return <Landmark className="w-5 h-5 text-amber-600 dark:text-amber-400" />;
    }
  };

  const totalBalance = accounts
    .filter((a) => a.isActive)
    .reduce((sum, a) => sum + parseFloat(a.currentBalance || '0'), 0);

  return (
    <div className="space-y-6 text-left pb-12">
      {/* Header & Balance Banner */}
      <Card variant="default" padding="lg" radius="3xl" className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Total Liquid Balance
          </span>
          <h2 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white font-mono mt-1">
            {formatCurrency(totalBalance.toFixed(2), currency)}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Across {accounts.filter((a) => a.isActive).length} active bank, cash, and digital accounts
          </p>
        </div>

        <Button
          onClick={handleAddNew}
          leftIcon={<Plus className="w-4 h-4" />}
          className="bg-violet-600 hover:bg-violet-500 text-white min-h-[44px] sm:min-h-[38px]"
        >
          Add Account
        </Button>
      </Card>

      {/* Account Cards Grid */}
      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <Card key={i} variant="skeleton" padding="none" radius="2xl" className="h-44" />
          ))}
        </div>
      ) : accounts.length === 0 ? (
        <EmptyState
          icon={<Landmark className="w-6 h-6 text-violet-600 dark:text-violet-400" />}
          title="No Accounts Found"
          description="Add your first bank account, cash stash, or digital wallet to start tracking financial flows."
          actionLabel="Add First Account"
          onAction={handleAddNew}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {accounts.map((acc) => {
            const balNum = parseFloat(acc.currentBalance);
            const isNegative = balNum < 0;

            return (
              <Card
                key={acc.id}
                variant={acc.isActive ? 'interactive' : 'default'}
                disabled={!acc.isActive}
                padding="md"
                radius="2xl"
                className="relative flex flex-col justify-between"
              >
                <div>
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-3 mb-4">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-slate-50 dark:bg-[#07080D] border border-slate-200 dark:border-white/[0.06] flex items-center justify-center shrink-0">
                        {getAccountIcon(acc.type)}
                      </div>
                      <div>
                        <h4 className="text-sm font-semibold text-slate-900 dark:text-white tracking-tight">{acc.name}</h4>
                        <p className="text-xs text-slate-500 dark:text-slate-400">{acc.institution || acc.type}</p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <Badge variant={acc.isActive ? 'emerald' : 'slate'} size="sm">
                        {acc.isActive ? 'Active' : 'Inactive'}
                      </Badge>
                    </div>
                  </div>

                  {/* Balance Display */}
                  <Card variant="subtle" padding="none" radius="xl" className="my-3 p-3.5">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 block mb-0.5">
                      {acc.type === 'CREDIT_CARD' ? 'Outstanding Debt / Balance' : 'Current Available Balance'}
                    </span>
                    <p
                      className={`text-xl font-bold font-mono ${
                        isNegative ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-slate-100'
                      }`}
                    >
                      {formatCurrency(acc.currentBalance, acc.currency || currency)}
                    </p>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 block">
                      Opening: {formatCurrency(acc.openingBalance, acc.currency || currency)}
                    </span>
                    {acc.type === 'CREDIT_CARD' && (
                      <p className="text-[11px] text-violet-700 dark:text-violet-300/90 mt-2 pt-2 border-t border-slate-200 dark:border-white/[0.06] leading-snug">
                        Credit card balances are tracked through this account and automatically affect your liabilities/net worth.
                      </p>
                    )}
                  </Card>
                </div>

                {/* Card Actions */}
                <div className="pt-3 border-t border-slate-200 dark:border-white/[0.06] flex items-center justify-between gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => handleToggleActive(acc)}
                    className="text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 transition-colors cursor-pointer min-h-[36px] flex items-center"
                  >
                    {acc.isActive ? 'Deactivate' : 'Reactivate'}
                  </button>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => handleReconcile(acc)}
                      className="inline-flex items-center justify-center w-9 h-9 rounded-lg text-slate-400 hover:text-violet-600 dark:hover:text-violet-400 hover:bg-slate-100 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
                      title="Reconcile balance with transaction ledger"
                      aria-label={`Reconcile balance for ${acc.name}`}
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleEdit(acc)}
                      className="inline-flex items-center justify-center w-9 h-9 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
                      title="Edit Account"
                      aria-label={`Edit account ${acc.name}`}
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRequestDelete(acc)}
                      className="inline-flex items-center justify-center w-9 h-9 rounded-lg text-rose-500/80 hover:text-rose-600 dark:text-rose-400/80 dark:hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
                      title="Delete Account"
                      aria-label={`Delete account ${acc.name}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Account Modal */}
      <AccountModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSuccess={loadAccounts}
        accountToEdit={editingAccount}
      />

      {/* Delete Confirmation Modal */}
      <ConfirmationModal
        isOpen={Boolean(accountToDelete)}
        onClose={() => {
          if (!isDeleting) setAccountToDelete(null);
        }}
        onConfirm={handleConfirmDelete}
        isLoading={isDeleting}
        actionType="DELETE"
        title="Delete Account?"
        message={
          accountToDelete
            ? `Are you sure you want to delete "${accountToDelete.name}"? Transactions associated with this account may be affected.`
            : ''
        }
        confirmLabel="Delete Account"
      />
    </div>
  );
};

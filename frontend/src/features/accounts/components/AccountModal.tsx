import React, { useState, useEffect } from 'react';
import { Account, AccountType } from '../../../types/index.ts';
import { Modal } from '../../../components/common/Modal.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Input } from '../../../components/common/Input.tsx';
import { Select } from '../../../components/common/Select.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { api } from '../../../services/api.ts';
import { formatCurrency } from '../../../utils/formatters.ts';
import { Lock, Info } from 'lucide-react';

interface AccountModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  accountToEdit?: Account | null;
}

export const AccountModal: React.FC<AccountModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  accountToEdit,
}) => {
  const [name, setName] = useState('');
  const [type, setType] = useState<AccountType>('BANK');
  const [institution, setInstitution] = useState('');
  const [openingBalance, setOpeningBalance] = useState('0.00');
  const [currency, setCurrency] = useState('INR');
  const [isActive, setIsActive] = useState(true);
  const [isLoading, setIsLoading] = useState(false);

  const { success, error } = useToast();

  useEffect(() => {
    if (accountToEdit) {
      setName(accountToEdit.name);
      setType(accountToEdit.type);
      setInstitution(accountToEdit.institution || '');
      setOpeningBalance(accountToEdit.openingBalance);
      setCurrency(accountToEdit.currency);
      setIsActive(accountToEdit.isActive);
    } else {
      setName('');
      setType('BANK');
      setInstitution('');
      setOpeningBalance('0.00');
      setCurrency('INR');
      setIsActive(true);
    }
  }, [accountToEdit, isOpen]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);

    try {
      if (accountToEdit) {
        await api.accounts.update(accountToEdit.id, {
          name,
          type,
          institution: institution || null,
          currency,
          isActive,
        });
        success('Account updated successfully');
      } else {
        await api.accounts.create({
          name,
          type,
          institution: institution || null,
          openingBalance,
          currency,
          isActive,
        });
        success('Account created successfully');
      }
      onSuccess();
      onClose();
    } catch (err: any) {
      error(err.message || 'Failed to save account');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={accountToEdit ? 'Edit Financial Account' : 'Add Financial Account'}
      description="Track balances across bank accounts, cash, credit cards, and digital wallets"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <Input
          label="Account Name"
          placeholder="e.g. HDFC Salary Account, Physical Wallet"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Select
            label="Account Type"
            value={type}
            onChange={(e) => setType(e.target.value as AccountType)}
            options={[
              { value: 'BANK', label: 'Bank Account' },
              { value: 'CASH', label: 'Cash in Hand' },
              { value: 'CREDIT_CARD', label: 'Credit Card' },
              { value: 'WALLET', label: 'Digital / UPI Wallet' },
              { value: 'OTHER', label: 'Other Account' },
            ]}
          />

          <Input
            label="Institution / Bank"
            placeholder="e.g. HDFC, SBI, ICICI"
            value={institution}
            onChange={(e) => setInstitution(e.target.value)}
          />
        </div>

        {!accountToEdit ? (
          <div>
            <Input
              label="Opening Balance"
              type="number"
              step="0.01"
              placeholder="0.00"
              value={openingBalance}
              onChange={(e) => setOpeningBalance(e.target.value)}
              required
              helperText={
                type === 'CREDIT_CARD'
                  ? 'Use negative value for outstanding dues (e.g. -5000). Credit card balances are tracked through this account and automatically affect your liabilities/net worth.'
                  : 'Starting baseline balance before recorded transactions'
              }
            />
            {type === 'CREDIT_CARD' && (
              <div className="mt-2.5 p-3 rounded-xl bg-violet-50 text-violet-800 border border-violet-200 dark:bg-violet-950/30 dark:border-violet-500/20 dark:text-violet-300 text-xs flex items-start gap-2">
                <Info className="w-4 h-4 shrink-0 mt-0.5 text-violet-600 dark:text-violet-400" />
                <span>Credit card balances are tracked through this account and automatically affect your liabilities/net worth.</span>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#07080D] border border-slate-200 dark:border-white/[0.06]">
                <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 mb-1">
                  <Lock className="w-3.5 h-3.5 text-slate-400" />
                  <span className="font-medium">Opening Balance (Read-Only)</span>
                </div>
                <span className="text-sm font-bold font-mono text-slate-900 dark:text-white">
                  {formatCurrency(accountToEdit.openingBalance, accountToEdit.currency)}
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#07080D] border border-slate-200 dark:border-white/[0.06]">
                <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 mb-1">
                  <Lock className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />
                  <span className="font-medium">Current Balance (Read-Only)</span>
                </div>
                <span className="text-sm font-bold font-mono text-slate-900 dark:text-white">
                  {formatCurrency(accountToEdit.currentBalance, accountToEdit.currency)}
                </span>
              </div>
            </div>

            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed flex items-start gap-1.5 px-1">
              <Info className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
              <span>
                Balance is calculated from your opening balance and transactions.
              </span>
            </p>
          </div>
        )}

        <div className="flex items-center gap-2 pt-2">
          <input
            type="checkbox"
            id="account-is-active"
            checked={isActive}
            onChange={(e) => setIsActive(e.target.checked)}
            className="w-4 h-4 rounded bg-white dark:bg-[#07080D] border-slate-300 dark:border-white/[0.1] text-violet-600 focus:ring-violet-500 cursor-pointer"
          />
          <label htmlFor="account-is-active" className="text-xs text-slate-700 dark:text-slate-300 select-none cursor-pointer">
            Active Account (Include in Total Balance and Net Worth)
          </label>
        </div>

        <div className="flex items-center justify-end gap-2 pt-4 border-t border-slate-200 dark:border-white/[0.06]">
          <Button type="button" onClick={onClose} variant="ghost" size="sm">
            Cancel
          </Button>
          <Button type="submit" size="sm" isLoading={isLoading} className="bg-violet-600 hover:bg-violet-500 text-white">
            {accountToEdit ? 'Save Changes' : 'Create Account'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};

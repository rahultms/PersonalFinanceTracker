import React, { useState, useEffect } from 'react';
import { InvestmentAccount, InvestmentAccountType } from '../../../types/index.ts';
import { Modal } from '../../../components/common/Modal.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Input } from '../../../components/common/Input.tsx';
import { Select } from '../../../components/common/Select.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { api } from '../../../services/api.ts';
import { Sparkles } from 'lucide-react';

interface InvestmentAccountModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  accountToEdit?: InvestmentAccount | null;
}

const POPULAR_PLATFORMS = [
  'Zerodha',
  'Groww',
  'Upstox',
  'Angel One',
  'ICICI Direct',
  'HDFC Sky',
  'Kotak Securities',
  'Kuvera',
  'Coin by Zerodha',
  'CAMS / KFintech',
  'SBI Securities',
  'Other',
];

export const InvestmentAccountModal: React.FC<InvestmentAccountModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  accountToEdit,
}) => {
  const [name, setName] = useState('');
  const [platform, setPlatform] = useState('');
  const [accountType, setAccountType] = useState<InvestmentAccountType>('BROKER');
  const [accountIdentifier, setAccountIdentifier] = useState('');
  const [currency, setCurrency] = useState('INR');
  const [isLoading, setIsLoading] = useState(false);

  const { success, error } = useToast();

  useEffect(() => {
    if (accountToEdit) {
      setName(accountToEdit.name || '');
      setPlatform(accountToEdit.platform || '');
      setAccountType(accountToEdit.accountType || 'BROKER');
      setAccountIdentifier(accountToEdit.accountIdentifier || '');
      setCurrency(accountToEdit.currency || 'INR');
    } else {
      setName('');
      setPlatform('');
      setAccountType('BROKER');
      setAccountIdentifier('');
      setCurrency('INR');
    }
  }, [accountToEdit, isOpen]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      error('Account name is required');
      return;
    }

    setIsLoading(true);
    try {
      if (accountToEdit) {
        await api.investments.updateAccount(accountToEdit.id, {
          name: name.trim(),
          platform: platform.trim() || null,
          accountType,
          accountIdentifier: accountIdentifier.trim() || null,
          currency: currency.trim() || 'INR',
        });
        success('Investment account updated successfully');
      } else {
        await api.investments.createAccount({
          name: name.trim(),
          platform: platform.trim() || null,
          accountType,
          accountIdentifier: accountIdentifier.trim() || null,
          currency: currency.trim() || 'INR',
        });
        success('Investment account created successfully');
      }
      onSuccess();
      onClose();
    } catch (err: any) {
      error(err.message || 'Failed to save investment account');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={accountToEdit ? 'Edit Investment Account' : 'Add Investment Account'}
      description="Connect your brokerage, mutual fund portal, or deposit depository account"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <Input
          id="investment-account-name"
          label="Account Name"
          placeholder="e.g. Zerodha Equity, Groww MF, Upstox Pro"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
        />

        <div className="space-y-1.5">
          <Input
            id="investment-account-platform"
            label="Platform / Broker"
            placeholder="e.g. Zerodha, Groww, Angel One, Kuvera"
            value={platform}
            onChange={(e) => setPlatform(e.target.value)}
          />
          <div className="flex flex-wrap gap-1.5 pt-1">
            {POPULAR_PLATFORMS.slice(0, 6).map((plat) => (
              <button
                key={plat}
                type="button"
                onClick={() => {
                  setPlatform(plat);
                  if (!name) setName(`${plat} Account`);
                }}
                className="text-[10px] font-medium px-2 py-0.5 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-600 hover:text-slate-900 border border-slate-200 dark:bg-white/[0.04] dark:hover:bg-white/[0.08] dark:text-slate-400 dark:hover:text-slate-200 dark:border-white/[0.06] transition-colors cursor-pointer"
              >
                {plat}
              </button>
            ))}
          </div>
        </div>

        <Select
          id="investment-account-type"
          label="Account Classification"
          value={accountType}
          onChange={(e) => setAccountType(e.target.value as InvestmentAccountType)}
          options={[
            { value: 'BROKER', label: 'Brokerage & Demat Account (Stocks, ETFs)' },
            { value: 'MUTUAL_FUND_PLATFORM', label: 'Mutual Fund Platform (Coin, Kuvera, AMC)' },
            { value: 'BANK', label: 'Banking & Depository (FD, RD, Gold Bonds)' },
            { value: 'OTHER', label: 'Other Investment Depository' },
          ]}
        />

        <Input
          id="investment-account-identifier"
          label="Client / Demat ID (Optional)"
          placeholder="e.g. ZER123456 or DP ID"
          value={accountIdentifier}
          onChange={(e) => setAccountIdentifier(e.target.value)}
        />

        <div className="flex items-center gap-2 p-3 rounded-xl bg-violet-50 dark:bg-violet-950/20 border border-violet-200 dark:border-violet-500/20 text-xs text-violet-800 dark:text-violet-300">
          <Sparkles className="w-4 h-4 text-violet-600 dark:text-violet-400 shrink-0" />
          <span>Balances are derived from real portfolio holdings and cash flow movements.</span>
        </div>

        <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200 dark:border-white/[0.08]">
          <Button
            type="button"
            variant="ghost"
            onClick={onClose}
            disabled={isLoading}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            isLoading={isLoading}
            className="bg-violet-600 hover:bg-violet-500 text-white"
          >
            {accountToEdit ? 'Save Changes' : 'Create Account'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};

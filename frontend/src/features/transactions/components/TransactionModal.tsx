import React, { useState, useEffect } from 'react';
import { Transaction, TransactionType, Account, Category } from '../../../types/index.ts';
import { Modal } from '../../../components/common/Modal.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Input } from '../../../components/common/Input.tsx';
import { Select } from '../../../components/common/Select.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { api } from '../../../services/api.ts';
import { ArrowDownLeft, ArrowUpRight, ArrowLeftRight } from 'lucide-react';

const STRICT_MONETARY_AMOUNT_REGEX = /^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/;
const DECIMAL_NUMBER_REGEX = /^(?:\d+(?:\.\d+)?|\.\d+)$/;

export function validateTransactionAmountInput(rawAmount: string): string | null {
  const trimmed = rawAmount.trim();
  if (!trimmed) {
    return 'Amount must be greater than zero.';
  }
  if (trimmed.startsWith('-')) {
    return 'Amount must be greater than zero.';
  }
  if (!DECIMAL_NUMBER_REGEX.test(trimmed)) {
    return 'Amount must be a valid number greater than zero.';
  }
  if (!STRICT_MONETARY_AMOUNT_REGEX.test(trimmed)) {
    return 'Amount must have at most 2 decimal places (minimum ₹0.01).';
  }
  const [intPart = '0', fracPart = ''] = trimmed.split('.');
  const normalizedInt = intPart.replace(/^0+/, '') || '0';
  const paddedFrac = fracPart.padEnd(2, '0');
  const paise = BigInt(normalizedInt) * BigInt(100) + BigInt(paddedFrac);
  if (paise < BigInt(1)) {
    return 'Amount must be at least ₹0.01.';
  }
  return null;
}

export function validateTransactionDescriptionInput(rawDescription: string): {
  trimmed: string;
  error: string | null;
} {
  const trimmed = rawDescription.trim();
  if (!trimmed) {
    return { trimmed: '', error: 'Description is required.' };
  }
  return { trimmed, error: null };
}

export function resolveDestinationAccountAfterSourceChange(
  nextSourceAccountId: string,
  currentDestinationAccountId: string
): string {
  if (nextSourceAccountId && currentDestinationAccountId === nextSourceAccountId) {
    return '';
  }
  return currentDestinationAccountId;
}

export function validateTransactionFormSubmission(input: {
  type: TransactionType;
  accountId: string;
  destinationAccountId: string;
  amount: string;
  description: string;
}): {
  error: string | null;
  normalizedAmount: string;
  normalizedDescription: string;
} {
  const amountError = validateTransactionAmountInput(input.amount);
  if (amountError) {
    return { error: amountError, normalizedAmount: '', normalizedDescription: '' };
  }
  const descriptionResult = validateTransactionDescriptionInput(input.description);
  if (descriptionResult.error) {
    return { error: descriptionResult.error, normalizedAmount: '', normalizedDescription: '' };
  }
  if (!input.accountId) {
    return { error: 'Please select an account.', normalizedAmount: '', normalizedDescription: '' };
  }
  if (
    input.type === 'TRANSFER' &&
    (!input.destinationAccountId || input.destinationAccountId === input.accountId)
  ) {
    return {
      error: 'Please select a distinct destination account for the transfer.',
      normalizedAmount: '',
      normalizedDescription: '',
    };
  }
  return {
    error: null,
    normalizedAmount: input.amount.trim(),
    normalizedDescription: descriptionResult.trimmed,
  };
}

interface TransactionModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  transactionToEdit?: Transaction | null;
  defaultType?: TransactionType;
}

export const TransactionModal: React.FC<TransactionModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  transactionToEdit,
  defaultType = 'EXPENSE',
}) => {
  const [type, setType] = useState<TransactionType>(defaultType);
  const [accountId, setAccountId] = useState('');
  const [destinationAccountId, setDestinationAccountId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [amount, setAmount] = useState('');
  const [transactionDate, setTransactionDate] = useState(new Date().toISOString().split('T')[0]);
  const [description, setDescription] = useState('');
  const [notes, setNotes] = useState('');

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [isLoading, setIsLoading] = useState(false);

  const { success, error } = useToast();

  useEffect(() => {
    if (isOpen) {
      // Load accounts and categories
      Promise.all([api.accounts.getAll(), api.categories.getAll()])
        .then(([accs, cats]) => {
          setAccounts(accs);
          setCategories(cats);

          if (transactionToEdit) {
            setType(transactionToEdit.type);
            setAccountId(transactionToEdit.accountId);
            setDestinationAccountId(transactionToEdit.destinationAccountId || '');
            setCategoryId(transactionToEdit.categoryId || '');
            setAmount(transactionToEdit.amount);
            const dateStr = transactionToEdit.transactionDate
              ? new Date(transactionToEdit.transactionDate).toISOString().split('T')[0]
              : new Date().toISOString().split('T')[0];
            setTransactionDate(dateStr);
            setDescription(transactionToEdit.description);
            setNotes(transactionToEdit.notes || '');
          } else {
            const activeAccs = accs.filter((a) => a.isActive !== false);
            setType(defaultType);
            setAccountId(activeAccs.length > 0 ? activeAccs[0].id : '');
            setDestinationAccountId(activeAccs.length > 1 ? activeAccs[1].id : '');
            const matchingCats = cats.filter((c) => c.type === defaultType && c.isActive !== false);
            setCategoryId(matchingCats.length > 0 ? matchingCats[0].id : '');
            setAmount('');
            setTransactionDate(new Date().toISOString().split('T')[0]);
            setDescription('');
            setNotes('');
          }
        })
        .catch((err) => {
          error('Failed to load accounts/categories');
        });
    }
  }, [isOpen, transactionToEdit, defaultType]);

  // Update default category when type changes
  const handleTypeChange = (newType: TransactionType) => {
    setType(newType);
    if (newType !== 'TRANSFER') {
      const matchingCats = categories.filter((c) => c.type === newType && c.isActive !== false);
      setCategoryId(matchingCats.length > 0 ? matchingCats[0].id : '');
    } else {
      setCategoryId('');
    }
  };

  const handleSourceAccountChange = (nextSourceAccountId: string) => {
    setAccountId(nextSourceAccountId);
    setDestinationAccountId((prevDest) =>
      resolveDestinationAccountAfterSourceChange(nextSourceAccountId, prevDest)
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const validation = validateTransactionFormSubmission({
      type,
      accountId,
      destinationAccountId,
      amount,
      description,
    });
    if (validation.error) {
      error(validation.error);
      return;
    }

    setIsLoading(true);
    try {
      const payload: any = {
        accountId,
        type,
        amount: validation.normalizedAmount,
        transactionDate: new Date(transactionDate).toISOString(),
        description: validation.normalizedDescription,
        notes: notes || null,
        categoryId: type !== 'TRANSFER' ? categoryId || null : null,
        destinationAccountId: type === 'TRANSFER' ? destinationAccountId : null,
      };

      if (transactionToEdit) {
        await api.transactions.update(transactionToEdit.id, payload);
        success('Transaction updated successfully');
      } else {
        await api.transactions.create(payload);
        success('Transaction recorded successfully');
      }
      onSuccess();
      onClose();
    } catch (err: any) {
      error(err.message || 'Failed to save transaction');
    } finally {
      setIsLoading(false);
    }
  };

  const selectableSourceAccounts = accounts.filter(
    (a) => a.isActive !== false || Boolean(transactionToEdit && a.id === transactionToEdit.accountId)
  );
  const selectableDestinationAccounts = accounts.filter(
    (a) =>
      a.id !== accountId &&
      (a.isActive !== false || Boolean(transactionToEdit && a.id === transactionToEdit.destinationAccountId))
  );
  const filteredCategories = categories.filter(
    (c) =>
      c.type === type &&
      (c.isActive !== false || Boolean(transactionToEdit && c.id === transactionToEdit.categoryId))
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={transactionToEdit ? 'Edit Transaction' : 'Record Transaction'}
      description="Record money inflow, expense outflow, or transfer between accounts"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Transaction Type Selector Pills */}
        <div className="grid grid-cols-3 gap-2 p-1 bg-slate-100 dark:bg-[#07080D] rounded-2xl border border-slate-200 dark:border-white/[0.06]">
          <button
            type="button"
            onClick={() => handleTypeChange('EXPENSE')}
            className={`flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl text-xs font-semibold transition-all cursor-pointer min-h-[44px] sm:min-h-[38px] ${
              type === 'EXPENSE'
                ? 'bg-rose-500/20 text-rose-700 dark:text-rose-300 border border-rose-500/40 shadow-sm'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <ArrowUpRight className="w-3.5 h-3.5" />
            <span>Expense</span>
          </button>
          <button
            type="button"
            onClick={() => handleTypeChange('INCOME')}
            className={`flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl text-xs font-semibold transition-all cursor-pointer min-h-[44px] sm:min-h-[38px] ${
              type === 'INCOME'
                ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/40 shadow-sm'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <ArrowDownLeft className="w-3.5 h-3.5" />
            <span>Income</span>
          </button>
          <button
            type="button"
            onClick={() => handleTypeChange('TRANSFER')}
            className={`flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl text-xs font-semibold transition-all cursor-pointer min-h-[44px] sm:min-h-[38px] ${
              type === 'TRANSFER'
                ? 'bg-cyan-500/20 text-cyan-700 dark:text-cyan-300 border border-cyan-500/40 shadow-sm'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            <ArrowLeftRight className="w-3.5 h-3.5" />
            <span>Transfer</span>
          </button>
        </div>

        {/* Amount & Date */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input
            label="Amount"
            type="number"
            step="0.01"
            min="0.01"
            placeholder="0.00"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            required
            autoFocus
          />

          <Input
            label="Transaction Date"
            type="date"
            value={transactionDate}
            onChange={(e) => setTransactionDate(e.target.value)}
            required
          />
        </div>

        {/* Account Selector(s) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Select
            label={type === 'TRANSFER' ? 'From Account' : 'Account'}
            value={accountId}
            onChange={(e) => handleSourceAccountChange(e.target.value)}
            required
          >
            <option value="">Select Account</option>
            {selectableSourceAccounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.name} ({acc.type}){acc.isActive === false ? ' [Archived]' : ''}
              </option>
            ))}
          </Select>

          {type === 'TRANSFER' ? (
            <Select
              label="To Destination Account"
              value={destinationAccountId}
              onChange={(e) => setDestinationAccountId(e.target.value)}
              required
            >
              <option value="">Select Destination</option>
              {selectableDestinationAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name} ({acc.type}){acc.isActive === false ? ' [Archived]' : ''}
                </option>
              ))}
            </Select>
          ) : (
            <Select
              label="Category"
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
            >
              <option value="">Uncategorized</option>
              {filteredCategories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}{c.isActive === false ? ' [Archived]' : ''}
                </option>
              ))}
            </Select>
          )}
        </div>

        {/* Description */}
        <Input
          label="Description"
          placeholder="e.g. Grocery store, Salary payout, Rent payment"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          required
        />

        {/* Notes */}
        <Input
          label="Optional Notes"
          placeholder="e.g. Receipt #1042 or memo"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />

        {/* Action Buttons */}
        <div className="flex items-center justify-end gap-2 pt-4 border-t border-slate-200 dark:border-white/[0.06]">
          <Button type="button" onClick={onClose} variant="ghost" size="sm" className="min-h-[44px] sm:min-h-[38px]">
            Cancel
          </Button>
          <Button type="submit" size="sm" isLoading={isLoading} className="bg-violet-600 hover:bg-violet-500 text-white min-h-[44px] sm:min-h-[38px]">
            {transactionToEdit ? 'Update Transaction' : 'Save Transaction'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};

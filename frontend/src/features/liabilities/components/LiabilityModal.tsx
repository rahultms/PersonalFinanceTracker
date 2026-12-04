import React, { useState, useEffect } from 'react';
import { Liability, LiabilityType } from '../../../types/index.ts';
import { Modal } from '../../../components/common/Modal.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Input } from '../../../components/common/Input.tsx';
import { Select } from '../../../components/common/Select.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { api } from '../../../services/api.ts';

interface LiabilityModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  liabilityToEdit?: Liability | null;
}

const DEFAULT_LIABILITY_TYPES: { value: LiabilityType; label: string }[] = [
  { value: 'HOME_LOAN', label: 'Home Loan / Mortgage' },
  { value: 'CAR_LOAN', label: 'Car / Auto Loan' },
  { value: 'PERSONAL_LOAN', label: 'Personal Loan' },
  { value: 'OTHER', label: 'Other Loan / Obligation' },
];

export const LiabilityModal: React.FC<LiabilityModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  liabilityToEdit,
}) => {
  const [name, setName] = useState('');
  const [type, setType] = useState<LiabilityType>('HOME_LOAN');
  const [principalAmount, setPrincipalAmount] = useState('');
  const [outstandingAmount, setOutstandingAmount] = useState('');
  const [interestRate, setInterestRate] = useState('');
  const [emiAmount, setEmiAmount] = useState('');
  const [startDate, setStartDate] = useState(new Date().toISOString().split('T')[0]);
  const [endDate, setEndDate] = useState('');
  const [notes, setNotes] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [isLoading, setIsLoading] = useState(false);

  const liabilityOptions = React.useMemo(() => {
    if (liabilityToEdit?.type === 'CREDIT_CARD') {
      return [
        ...DEFAULT_LIABILITY_TYPES,
        { value: 'CREDIT_CARD' as LiabilityType, label: 'Credit Card (Legacy Record)' },
      ];
    }
    return DEFAULT_LIABILITY_TYPES;
  }, [liabilityToEdit]);

  const { success, error } = useToast();

  useEffect(() => {
    if (liabilityToEdit) {
      setName(liabilityToEdit.name);
      setType(liabilityToEdit.type || 'HOME_LOAN');
      setPrincipalAmount(liabilityToEdit.principalAmount || '');
      setOutstandingAmount(liabilityToEdit.outstandingAmount);
      setInterestRate(liabilityToEdit.interestRate || '0.00');
      setEmiAmount(liabilityToEdit.emiAmount || '');
      setStartDate(
        liabilityToEdit.startDate
          ? new Date(liabilityToEdit.startDate).toISOString().split('T')[0]
          : new Date().toISOString().split('T')[0]
      );
      setEndDate(
        liabilityToEdit.endDate
          ? new Date(liabilityToEdit.endDate).toISOString().split('T')[0]
          : ''
      );
      setNotes(liabilityToEdit.notes || '');
      setIsActive(liabilityToEdit.isActive !== undefined ? liabilityToEdit.isActive : true);
    } else {
      setName('');
      setType('HOME_LOAN');
      setPrincipalAmount('');
      setOutstandingAmount('');
      setInterestRate('8.50');
      setEmiAmount('');
      setStartDate(new Date().toISOString().split('T')[0]);
      setEndDate('');
      setNotes('');
      setIsActive(true);
    }
  }, [liabilityToEdit, isOpen]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      error('Liability name is required');
      return;
    }
    if (!outstandingAmount || isNaN(Number(outstandingAmount)) || Number(outstandingAmount) < 0) {
      error('Please enter a valid outstanding balance');
      return;
    }

    setIsLoading(true);
    try {
      const payload = {
        name: name.trim(),
        type,
        principalAmount: principalAmount ? Number(principalAmount).toFixed(2) : Number(outstandingAmount).toFixed(2),
        outstandingAmount: Number(outstandingAmount).toFixed(2),
        interestRate: interestRate ? Number(interestRate).toFixed(2) : '0.00',
        emiAmount: emiAmount ? Number(emiAmount).toFixed(2) : null,
        startDate: startDate ? new Date(startDate).toISOString() : null,
        endDate: endDate ? new Date(endDate).toISOString() : null,
        notes: notes.trim() || null,
        isActive,
      };

      if (liabilityToEdit) {
        await api.liabilities.update(liabilityToEdit.id, payload);
        success('Liability details updated successfully');
      } else {
        await api.liabilities.create(payload);
        success('Loan added to liabilities ledger');
      }
      onSuccess();
      onClose();
    } catch (err: any) {
      error(err.message || 'Failed to save liability');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={liabilityToEdit ? 'Edit Liability / Loan' : 'Record Liability / Loan'}
      description="Track mortgages, vehicle loans, personal debt, and monthly EMIs"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <Input
          label="Liability / Loan Name"
          placeholder="e.g. HDFC Home Loan, Axis Auto Finance"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Select
            label="Liability Type"
            value={type}
            onChange={(e) => setType(e.target.value as LiabilityType)}
            options={liabilityOptions}
          />

          <Input
            label="Interest Rate (% p.a.)"
            type="number"
            step="0.01"
            placeholder="8.50"
            value={interestRate}
            onChange={(e) => setInterestRate(e.target.value)}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input
            label="Original Principal Amount"
            type="number"
            step="0.01"
            placeholder="0.00"
            value={principalAmount}
            onChange={(e) => {
              setPrincipalAmount(e.target.value);
              if (!outstandingAmount) setOutstandingAmount(e.target.value);
            }}
          />

          <Input
            label="Current Outstanding Balance"
            type="number"
            step="0.01"
            placeholder="0.00"
            value={outstandingAmount}
            onChange={(e) => setOutstandingAmount(e.target.value)}
            required
            helperText="Deducted directly from Net Worth"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input
            label="Monthly EMI Amount"
            type="number"
            step="0.01"
            placeholder="0.00"
            value={emiAmount}
            onChange={(e) => setEmiAmount(e.target.value)}
          />

          <Input
            label="Start Date"
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input
            label="Expected Payoff / End Date"
            type="date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
          />

          <Input
            label="Notes / Terms"
            placeholder="e.g. Floating rate, auto-debit on 5th"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </div>

        <div className="flex items-center gap-2 pt-1">
          <input
            id="liability-active-checkbox"
            type="checkbox"
            checked={isActive}
            onChange={(e) => setIsActive(e.target.checked)}
            className="w-4 h-4 rounded bg-white dark:bg-[#07080D] border-slate-300 dark:border-white/[0.12] text-violet-600 focus:ring-violet-500 cursor-pointer"
          />
          <label htmlFor="liability-active-checkbox" className="text-xs text-slate-700 dark:text-slate-300 font-medium cursor-pointer">
            Active Liability (Include in dynamic Net Worth calculation)
          </label>
        </div>

        <div className="flex items-center justify-end gap-2 pt-4 border-t border-slate-200/80 dark:border-white/[0.08]">
          <Button type="button" onClick={onClose} variant="ghost" size="sm">
            Cancel
          </Button>
          <Button type="submit" size="sm" isLoading={isLoading}>
            {liabilityToEdit ? 'Save Changes' : 'Record Loan'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};

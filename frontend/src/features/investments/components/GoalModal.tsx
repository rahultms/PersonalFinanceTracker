import React, { useState, useEffect } from 'react';
import {
  InvestmentGoal,
  InvestmentGoalType,
  InvestmentGoalPriority,
  InvestmentGoalStatus,
  InvestmentAccount,
} from '../../../types/index.ts';
import { Modal } from '../../../components/common/Modal.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Input } from '../../../components/common/Input.tsx';
import { Select } from '../../../components/common/Select.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { api } from '../../../services/api.ts';
import { Target } from 'lucide-react';

interface GoalModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  goalToEdit?: InvestmentGoal | null;
}

const GOAL_TYPE_OPTIONS: { value: InvestmentGoalType; label: string }[] = [
  { value: 'EDUCATION', label: 'Child Education' },
  { value: 'HOME', label: 'Home Purchase' },
  { value: 'RETIREMENT', label: 'Retirement Fund' },
  { value: 'VEHICLE', label: 'Car / Vehicle Purchase' },
  { value: 'EMERGENCY_FUND', label: 'Emergency Fund' },
  { value: 'TRAVEL', label: 'Vacation / Travel' },
  { value: 'CUSTOM', label: 'Custom Goal' },
];

const PRIORITY_OPTIONS: { value: InvestmentGoalPriority; label: string }[] = [
  { value: 'HIGH', label: 'High Priority' },
  { value: 'MEDIUM', label: 'Medium Priority' },
  { value: 'LOW', label: 'Low Priority' },
];

const STATUS_OPTIONS: { value: InvestmentGoalStatus; label: string }[] = [
  { value: 'ACTIVE', label: 'Active' },
  { value: 'PAUSED', label: 'Paused' },
  { value: 'COMPLETED', label: 'Completed' },
  { value: 'ARCHIVED', label: 'Archived' },
];

export const GoalModal: React.FC<GoalModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  goalToEdit,
}) => {
  const [name, setName] = useState('');
  const [goalType, setGoalType] = useState<InvestmentGoalType>('EDUCATION');
  const [targetAmount, setTargetAmount] = useState('');
  const [targetDate, setTargetDate] = useState('');
  const [currentAmount, setCurrentAmount] = useState('');
  const [linkedAccountId, setLinkedAccountId] = useState('');
  const [priority, setPriority] = useState<InvestmentGoalPriority>('MEDIUM');
  const [status, setStatus] = useState<InvestmentGoalStatus>('ACTIVE');
  const [description, setDescription] = useState('');

  const [accounts, setAccounts] = useState<InvestmentAccount[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const { success, error } = useToast();

  useEffect(() => {
    if (isOpen) {
      loadAccounts();
    }
  }, [isOpen]);

  const loadAccounts = async () => {
    try {
      const res = await api.investments.getAccounts();
      setAccounts(res || []);
    } catch {
      // Non-blocking: linked account is optional
    }
  };

  useEffect(() => {
    if (goalToEdit) {
      setName(goalToEdit.name || '');
      setGoalType(goalToEdit.goalType || 'EDUCATION');
      setTargetAmount(goalToEdit.targetAmount || '');
      setTargetDate(
        goalToEdit.targetDate ? new Date(goalToEdit.targetDate).toISOString().split('T')[0] : ''
      );
      setCurrentAmount(goalToEdit.currentAmount || '');
      setLinkedAccountId(goalToEdit.linkedAccountId || '');
      setPriority(goalToEdit.priority || 'MEDIUM');
      setStatus(goalToEdit.status || 'ACTIVE');
      setDescription(goalToEdit.description || '');
    } else {
      setName('');
      setGoalType('EDUCATION');
      setTargetAmount('');
      // Default target date 3 years from today
      const defaultDate = new Date();
      defaultDate.setFullYear(defaultDate.getFullYear() + 3);
      setTargetDate(defaultDate.toISOString().split('T')[0]);
      setCurrentAmount('0.00');
      setLinkedAccountId('');
      setPriority('MEDIUM');
      setStatus('ACTIVE');
      setDescription('');
    }
  }, [goalToEdit, isOpen]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      error('Goal name is required');
      return;
    }
    const numTarget = parseFloat(targetAmount);
    if (isNaN(numTarget) || numTarget <= 0) {
      error('Target amount must be greater than 0');
      return;
    }
    if (!targetDate) {
      error('Target date is required');
      return;
    }

    setIsLoading(true);
    try {
      const payload = {
        name: name.trim(),
        goalType,
        targetAmount,
        targetDate: new Date(targetDate).toISOString(),
        currentAmount: currentAmount.trim() ? currentAmount : '0.00',
        initialAmount: currentAmount.trim() ? currentAmount : '0.00',
        linkedAccountId: linkedAccountId ? linkedAccountId : null,
        priority,
        status,
        description: description.trim() ? description.trim() : null,
      };

      if (goalToEdit) {
        await api.goals.update(goalToEdit.id, payload);
        success('Investment goal updated successfully');
      } else {
        await api.goals.create(payload);
        success('Investment goal created successfully');
      }
      onSuccess();
      onClose();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to save investment goal';
      error(message);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={goalToEdit ? 'Edit Investment Goal' : 'Create Investment Goal'}
      description={
        goalToEdit
          ? 'Update your financial target and track ongoing progress'
          : 'Define a dedicated financial target with timeline and estimated monthly SIP'
      }
      size="md"
    >
      <form onSubmit={handleSubmit} className="space-y-4 pt-1">
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1.5">
            Goal Name <span className="text-rose-500">*</span>
          </label>
          <Input
            id="goal-name-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g., Child Higher Education, Home Down Payment"
            required
            autoFocus
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1.5">
              Goal Type / Category <span className="text-rose-500">*</span>
            </label>
            <Select
              id="goal-type-select"
              value={goalType}
              onChange={(e) => setGoalType(e.target.value as InvestmentGoalType)}
              options={GOAL_TYPE_OPTIONS}
            />
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1.5">
              Priority
            </label>
            <Select
              id="goal-priority-select"
              value={priority}
              onChange={(e) => setPriority(e.target.value as InvestmentGoalPriority)}
              options={PRIORITY_OPTIONS}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1.5">
              Target Amount (₹) <span className="text-rose-500">*</span>
            </label>
            <Input
              id="goal-target-amount-input"
              type="number"
              step="0.01"
              min="1"
              value={targetAmount}
              onChange={(e) => setTargetAmount(e.target.value)}
              placeholder="e.g., 2500000"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1.5">
              Target Date <span className="text-rose-500">*</span>
            </label>
            <Input
              id="goal-target-date-input"
              type="date"
              value={targetDate}
              onChange={(e) => setTargetDate(e.target.value)}
              required
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1.5">
              Current Saved Amount (₹)
            </label>
            <Input
              id="goal-current-amount-input"
              type="number"
              step="0.01"
              min="0"
              value={currentAmount}
              onChange={(e) => setCurrentAmount(e.target.value)}
              placeholder="0.00"
            />
            <p className="text-[11px] text-slate-500 mt-1">Starting balance or funds currently saved</p>
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1.5">
              Linked Account (Optional)
            </label>
            <Select
              id="goal-linked-account-select"
              value={linkedAccountId}
              onChange={(e) => setLinkedAccountId(e.target.value)}
              options={[
                { value: '', label: 'None (Unlinked / General Pool)' },
                ...accounts.map((acc) => ({
                  value: acc.id,
                  label: `${acc.name} (${acc.platform || acc.accountType})`,
                })),
              ]}
            />
            <p className="text-[11px] text-slate-500 mt-1">
              For portfolio reference & association only. Does not automatically sync or deduct account balances.
            </p>
          </div>
        </div>

        {goalToEdit && (
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1.5">
              Status
            </label>
            <Select
              id="goal-status-select"
              value={status}
              onChange={(e) => setStatus(e.target.value as InvestmentGoalStatus)}
              options={STATUS_OPTIONS}
            />
            <p className="text-[11px] text-slate-500 mt-1">
              Completed status is server-authoritative and automatically set when target amount is reached.
            </p>
          </div>
        )}

        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1.5">
            Description / Strategy Notes
          </label>
          <textarea
            id="goal-description-textarea"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={2}
            className="w-full bg-slate-50 dark:bg-[#07080D]/80 border border-slate-200 dark:border-white/[0.08] rounded-xl px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-200 placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:border-violet-500 focus:ring-1 focus:ring-violet-500/30 transition-all resize-none"
            placeholder="e.g., Invest in Nifty 50 Index Fund via ₹15,000 monthly SIP"
          />
        </div>

        <div className="flex justify-end gap-2.5 pt-3 border-t border-slate-200/90 dark:border-white/[0.08]">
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
            variant="primary"
            isLoading={isLoading}
            leftIcon={<Target className="w-4 h-4" />}
          >
            {goalToEdit ? 'Save Changes' : 'Create Goal'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};

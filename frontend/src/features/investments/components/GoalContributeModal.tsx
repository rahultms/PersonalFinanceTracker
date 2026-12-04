import React, { useState, useEffect } from 'react';
import Decimal from 'decimal.js';
import { InvestmentGoal } from '../../../types/index.ts';
import { Modal } from '../../../components/common/Modal.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Input } from '../../../components/common/Input.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { api } from '../../../services/api.ts';
import { PlusCircle, CheckCircle2, TrendingUp } from 'lucide-react';
import { formatCurrency } from '../../../utils/formatters.ts';

interface GoalContributeModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  goal: InvestmentGoal | null;
}

export const GoalContributeModal: React.FC<GoalContributeModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  goal,
}) => {
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState<'ADD' | 'SET'>('ADD');
  const [isLoading, setIsLoading] = useState(false);
  const { success, error } = useToast();

  useEffect(() => {
    if (isOpen) {
      setAmount('');
      setMode('ADD');
    }
  }, [isOpen]);

  if (!goal) return null;

  // Calculate live preview
  let previewCurrent = new Decimal(goal.currentAmount || '0');
  let previewRemaining = new Decimal(goal.remainingAmount || '0');
  let previewProgress = goal.progressPercentage;
  let willComplete = false;

  const numInput = parseFloat(amount);
  if (!isNaN(numInput) && numInput > 0) {
    try {
      const targetDec = new Decimal(goal.targetAmount);
      const inputDec = new Decimal(amount);
      if (mode === 'ADD') {
        previewCurrent = previewCurrent.plus(inputDec);
      } else {
        previewCurrent = inputDec;
      }
      previewRemaining = Decimal.max(0, targetDec.minus(previewCurrent));
      previewProgress = targetDec.isZero()
        ? 0
        : Decimal.min(100, Decimal.max(0, previewCurrent.dividedBy(targetDec).times(100)))
            .toDecimalPlaces(1)
            .toNumber();
      willComplete = previewCurrent.greaterThanOrEqualTo(targetDec);
    } catch {
      // ignore
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = parseFloat(amount);
    if (isNaN(num) || num <= 0) {
      error('Please enter a valid amount greater than 0');
      return;
    }

    setIsLoading(true);
    try {
      await api.goals.contribute(goal.id, amount, mode);
      success(
        mode === 'ADD'
          ? `Added ₹${formatCurrency(num)} to "${goal.name}"`
          : `Updated balance of "${goal.name}" to ₹${formatCurrency(num)}`
      );
      onSuccess();
      onClose();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to update goal progress';
      error(message);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Update Progress: ${goal.name}`}
      description="Record a new contribution or update the accumulated balance for this goal."
      size="sm"
    >
      <form onSubmit={handleSubmit} className="space-y-4 pt-1">
        {/* Goal Summary Header */}
        <div className="bg-slate-50 dark:bg-[#07080D]/80 border border-slate-200/90 dark:border-white/[0.08] rounded-xl p-3 flex justify-between items-center text-xs">
          <div>
            <span className="text-slate-500 block">Target Amount</span>
            <span className="text-sm font-semibold text-slate-900 dark:text-white">
              ₹{formatCurrency(parseFloat(goal.targetAmount))}
            </span>
          </div>
          <div className="text-right">
            <span className="text-slate-500 block">Current Saved</span>
            <span className="text-sm font-semibold text-emerald-600 dark:text-emerald-400">
              ₹{formatCurrency(parseFloat(goal.currentAmount))}
            </span>
          </div>
        </div>

        {goal.linkedAccountName && (
          <p className="text-[11px] text-slate-500">
            Linked to <span className="text-slate-700 dark:text-slate-400 font-medium">{goal.linkedAccountName}</span> for portfolio tracking. Progress updates are tracked directly on this goal.
          </p>
        )}

        {/* Mode Selector Tabs */}
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1.5">
            Update Mode
          </label>
          <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 dark:bg-[#07080D]/80 rounded-xl border border-slate-200/90 dark:border-white/[0.08]">
            <button
              type="button"
              onClick={() => setMode('ADD')}
              className={`py-2 px-3 text-xs font-medium rounded-lg transition-all ${
                mode === 'ADD'
                  ? 'bg-violet-600 text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/50 dark:hover:bg-white/[0.03]'
              }`}
            >
              + Add Contribution
            </button>
            <button
              type="button"
              onClick={() => setMode('SET')}
              className={`py-2 px-3 text-xs font-medium rounded-lg transition-all ${
                mode === 'SET'
                  ? 'bg-violet-600 text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/50 dark:hover:bg-white/[0.03]'
              }`}
            >
              Set New Balance
            </button>
          </div>
        </div>

        {/* Amount Input */}
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1.5">
            {mode === 'ADD' ? 'Contribution Amount (₹)' : 'New Total Balance (₹)'}{' '}
            <span className="text-rose-500">*</span>
          </label>
          <Input
            id="contribute-amount-input"
            type="number"
            step="0.01"
            min="1"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder={
              mode === 'ADD'
                ? `e.g., ${goal.monthlyContributionEstimate || '10000'}`
                : `e.g., ${goal.targetAmount}`
            }
            required
            autoFocus
          />
        </div>

        {/* Quick Amount Suggestion Chips */}
        {mode === 'ADD' && parseFloat(goal.monthlyContributionEstimate) > 0 && (
          <div className="flex flex-wrap gap-1.5">
            <span className="text-[11px] text-slate-500 mr-1 self-center">Suggested:</span>
            <button
              type="button"
              onClick={() => setAmount(goal.monthlyContributionEstimate)}
              className="text-[11px] px-2.5 py-1 rounded-lg bg-violet-50 dark:bg-white/[0.04] hover:bg-violet-100 dark:hover:bg-white/[0.08] text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-500/20 transition-all font-medium"
            >
              Monthly Estimate (₹{formatCurrency(parseFloat(goal.monthlyContributionEstimate))})
            </button>
            {parseFloat(goal.remainingAmount) > 0 && (
              <button
                type="button"
                onClick={() => setAmount(goal.remainingAmount)}
                className="text-[11px] px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-white/[0.04] hover:bg-slate-200 dark:hover:bg-white/[0.08] text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-white/[0.08] transition-all font-medium"
              >
                Pay Full Remaining (₹{formatCurrency(parseFloat(goal.remainingAmount))})
              </button>
            )}
          </div>
        )}

        {/* Live Calculation Preview */}
        {numInput > 0 && (
          <div className="p-3 bg-violet-50/80 dark:bg-violet-950/20 border border-violet-200 dark:border-violet-500/20 rounded-xl space-y-2">
            <div className="flex justify-between items-center text-xs">
              <span className="text-slate-600 dark:text-slate-400">Projected Progress</span>
              <span className="font-semibold text-violet-700 dark:text-violet-300">{previewProgress}%</span>
            </div>
            <div className="w-full h-1.5 bg-slate-200 dark:bg-white/[0.08] rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-violet-500 to-emerald-400 rounded-full transition-all duration-300"
                style={{ width: `${Math.min(100, previewProgress)}%` }}
              />
            </div>
            <div className="flex justify-between items-center text-[11px] text-slate-600 dark:text-slate-400 pt-0.5">
              <span>New Balance: ₹{formatCurrency(previewCurrent.toNumber())}</span>
              <span>Remaining: ₹{formatCurrency(previewRemaining.toNumber())}</span>
            </div>

            {willComplete && (
              <div className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400 pt-1 font-medium">
                <CheckCircle2 className="w-3.5 h-3.5" />
                This contribution reaches your target and marks the goal completed!
              </div>
            )}
          </div>
        )}

        {/* Actions */}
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
            leftIcon={<TrendingUp className="w-4 h-4" />}
          >
            {mode === 'ADD' ? 'Add Contribution' : 'Save Balance'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};

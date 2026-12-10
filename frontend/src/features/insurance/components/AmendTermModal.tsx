import React, { useEffect, useState } from 'react';
import {
  AmendInsuranceTermPayload,
  InsurancePolicy,
  InsurancePremiumFrequency,
} from '../../../types/index.ts';
import { api } from '../../../services/api.ts';
import { Modal } from '../../../components/common/Modal.tsx';
import { Input } from '../../../components/common/Input.tsx';
import { Select } from '../../../components/common/Select.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Card } from '../../../components/common/Card.tsx';
import {
  INSURANCE_FREQUENCY_OPTIONS,
  formatInsuranceApiError,
} from './InsuranceDashboardSection.tsx';
import { AlertCircle, ShieldAlert } from 'lucide-react';

interface AmendTermModalProps {
  isOpen: boolean;
  onClose: () => void;
  policy: InsurancePolicy | null;
  onSuccess: (message: string) => void;
}

const MONEY_REGEX = /^\d+(\.\d{1,2})?$/;

export const AmendTermModal: React.FC<AmendTermModalProps> = ({
  isOpen,
  onClose,
  policy,
  onSuccess,
}) => {
  const [reason, setReason] = useState('');
  const [sumInsured, setSumInsured] = useState('');
  const [premiumAmount, setPremiumAmount] = useState('');
  const [premiumFrequency, setPremiumFrequency] = useState<InsurancePremiumFrequency>('ANNUAL');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [renewalDate, setRenewalDate] = useState('');

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [apiError, setApiError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen || !policy) return;
    setReason('');
    setSumInsured(policy.sumInsured);
    setPremiumAmount(policy.premiumAmount);
    setPremiumFrequency(policy.premiumFrequency);
    setStartDate(policy.startDate);
    setEndDate(policy.endDate);
    setRenewalDate(policy.renewalDate);
    setFieldErrors({});
    setApiError(null);
    setIsSubmitting(false);
  }, [isOpen, policy]);

  if (!policy) return null;

  const trimmedReason = reason.trim();

  const normalizeMoneyStr = (val: string): string => {
    const n = Number(val);
    return Number.isFinite(n) ? n.toFixed(2) : val.trim();
  };

  const hasChanges =
    normalizeMoneyStr(sumInsured) !== normalizeMoneyStr(policy.sumInsured) ||
    normalizeMoneyStr(premiumAmount) !== normalizeMoneyStr(policy.premiumAmount) ||
    premiumFrequency !== policy.premiumFrequency ||
    startDate !== policy.startDate ||
    endDate !== policy.endDate ||
    renewalDate !== policy.renewalDate;

  const validate = (): boolean => {
    const errors: Record<string, string> = {};

    if (trimmedReason.length < 5) {
      errors.reason = 'Provide an amendment reason of at least 5 characters.';
    } else if (trimmedReason.length > 500) {
      errors.reason = 'Amendment reason must be 500 characters or fewer.';
    }

    if (!sumInsured.trim() || !MONEY_REGEX.test(sumInsured.trim()) || Number(sumInsured) < 0) {
      errors.sumInsured = 'Enter a valid non-negative amount (up to 2 decimal places).';
    }
    if (!premiumAmount.trim() || !MONEY_REGEX.test(premiumAmount.trim()) || Number(premiumAmount) <= 0) {
      errors.premiumAmount = 'Enter a positive amount (up to 2 decimal places).';
    }
    if (!startDate) errors.startDate = 'Start date is required.';
    if (!endDate) errors.endDate = 'End date is required.';
    if (!renewalDate) errors.renewalDate = 'Renewal date is required.';
    if (startDate && endDate && endDate < startDate) {
      errors.endDate = 'End date cannot be before start date.';
    }
    if (startDate && renewalDate && renewalDate < startDate) {
      errors.renewalDate = 'Renewal date cannot be before start date.';
    }
    if (!hasChanges) {
      errors.general = 'Change at least one coverage, premium, or date field to submit an amendment.';
    }

    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setApiError(null);

    if (!validate()) return;

    const payload: AmendInsuranceTermPayload = {
      reason: trimmedReason,
    };

    if (normalizeMoneyStr(sumInsured) !== normalizeMoneyStr(policy.sumInsured)) {
      payload.sumInsured = sumInsured.trim();
    }
    if (normalizeMoneyStr(premiumAmount) !== normalizeMoneyStr(policy.premiumAmount)) {
      payload.premiumAmount = premiumAmount.trim();
    }
    if (premiumFrequency !== policy.premiumFrequency) {
      payload.premiumFrequency = premiumFrequency;
    }
    if (startDate !== policy.startDate) payload.startDate = startDate;
    if (endDate !== policy.endDate) payload.endDate = endDate;
    if (renewalDate !== policy.renewalDate) payload.renewalDate = renewalDate;

    setIsSubmitting(true);
    try {
      await api.insurance.amendCurrentTerm(policy.id, payload);
      onSuccess('Current policy term amended and logged in the audit trail.');
      onClose();
    } catch (err: unknown) {
      setApiError(formatInsuranceApiError(err, 'Failed to amend current policy term.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={isSubmitting ? () => {} : onClose}
      title="Amend Current Policy Term"
      description={`${policy.policyName} (${policy.policyNumber})`}
      maxWidth="lg"
    >
      <form onSubmit={handleSubmit} className="space-y-5 text-left" noValidate>
        {/* Audit Notice */}
        <Card variant="subtle" padding="sm" radius="xl">
          <div className="flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-300">
            <ShieldAlert className="w-4 h-4 text-violet-600 dark:text-violet-400 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              This action updates the <strong>current active term only</strong> and permanently records
              a before/after entry in the amendment audit trail. Historical renewed terms are never
              modified.
            </p>
          </div>
        </Card>

        {(apiError || fieldErrors.general) && (
          <Card variant="error" padding="sm" radius="xl">
            <div className="flex items-start gap-2 text-xs text-rose-700 dark:text-rose-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
              <p>{apiError || fieldErrors.general}</p>
            </div>
          </Card>
        )}

        {/* Mandatory Reason */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="amend-reason-textarea"
              className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400"
            >
              Amendment Reason *
            </label>
            <span
              className={`text-[11px] font-mono tabular-nums ${
                trimmedReason.length < 5 || trimmedReason.length > 500
                  ? 'text-slate-500 dark:text-slate-400'
                  : 'text-emerald-600 dark:text-emerald-400'
              }`}
            >
              {trimmedReason.length}/500
            </span>
          </div>
          <textarea
            id="amend-reason-textarea"
            rows={3}
            maxLength={500}
            required
            placeholder="Explain why this term is being amended (e.g., mid-term endorsement rider added, insurer corrected policy end date)..."
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            aria-invalid={fieldErrors.reason ? true : undefined}
            className={`w-full bg-white dark:bg-[#0F1118] border rounded-xl py-2.5 px-3.5 text-sm text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 transition-colors focus:outline-none focus:ring-2 focus:ring-violet-500/40 ${
              fieldErrors.reason
                ? 'border-rose-500/80 dark:border-rose-500/70'
                : 'border-slate-200 dark:border-white/[0.08] hover:border-slate-300 dark:hover:border-white/[0.16]'
            }`}
          />
          {fieldErrors.reason && (
            <p className="text-xs font-medium text-rose-600 dark:text-rose-400">{fieldErrors.reason}</p>
          )}
        </div>

        {/* Editable Term Fields */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Input
            label="Sum Insured"
            type="number"
            step="0.01"
            min="0"
            value={sumInsured}
            onChange={(e) => setSumInsured(e.target.value)}
            error={fieldErrors.sumInsured}
          />
          <Input
            label="Premium Amount"
            type="number"
            step="0.01"
            min="0.01"
            value={premiumAmount}
            onChange={(e) => setPremiumAmount(e.target.value)}
            error={fieldErrors.premiumAmount}
          />
          <Select
            label="Premium Frequency"
            value={premiumFrequency}
            onChange={(e) => setPremiumFrequency(e.target.value as InsurancePremiumFrequency)}
            options={INSURANCE_FREQUENCY_OPTIONS}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Input
            label="Term Start Date"
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            error={fieldErrors.startDate}
          />
          <Input
            label="Term End Date"
            type="date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            error={fieldErrors.endDate}
          />
          <Input
            label="Policy Renewal Date"
            type="date"
            value={renewalDate}
            onChange={(e) => setRenewalDate(e.target.value)}
            error={fieldErrors.renewalDate}
          />
        </div>

        <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-200 dark:border-white/[0.08]">
          <Button type="button" variant="ghost" onClick={onClose} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button type="submit" isLoading={isSubmitting} disabled={isSubmitting || !hasChanges}>
            Record Amendment
          </Button>
        </div>
      </form>
    </Modal>
  );
};

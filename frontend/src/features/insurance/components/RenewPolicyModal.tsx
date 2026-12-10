import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  InsurancePolicy,
  InsurancePremiumFrequency,
  RenewInsurancePolicyPayload,
  RenewInsurancePolicyResult,
} from '../../../types/index.ts';
import { api } from '../../../services/api.ts';
import { Modal } from '../../../components/common/Modal.tsx';
import { Input } from '../../../components/common/Input.tsx';
import { Select } from '../../../components/common/Select.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Card } from '../../../components/common/Card.tsx';
import {
  INSURANCE_FREQUENCY_OPTIONS,
  addCalendarDays,
  formatCalendarDate,
  formatInsuranceApiError,
  generateIdempotencyKey,
} from './InsuranceDashboardSection.tsx';
import { AlertCircle, AlertTriangle, Info } from 'lucide-react';

interface RenewPolicyModalProps {
  isOpen: boolean;
  onClose: () => void;
  policy: InsurancePolicy | null;
  onSuccess: (result: RenewInsurancePolicyResult, message: string) => void;
}

const MONEY_REGEX = /^\d+(\.\d{1,2})?$/;

function diffDaysIso(fromIso: string, toIso: string): number {
  const [y1, m1, d1] = fromIso.split('-').map((n) => Number.parseInt(n, 10));
  const [y2, m2, d2] = toIso.split('-').map((n) => Number.parseInt(n, 10));
  const ms1 = Date.UTC(y1, m1 - 1, d1);
  const ms2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((ms2 - ms1) / 86_400_000);
}

export const RenewPolicyModal: React.FC<RenewPolicyModalProps> = ({
  isOpen,
  onClose,
  policy,
  onSuccess,
}) => {
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [renewalDate, setRenewalDate] = useState('');
  const [sumInsured, setSumInsured] = useState('');
  const [premiumAmount, setPremiumAmount] = useState('');
  const [premiumFrequency, setPremiumFrequency] = useState<InsurancePremiumFrequency>('ANNUAL');
  const [notes, setNotes] = useState('');
  const [reinstateLapsed, setReinstateLapsed] = useState(false);

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [apiError, setApiError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Stable idempotency key per distinct renewal payload so retries safely deduplicate
  const idempotencyKeyRef = useRef<string>(generateIdempotencyKey('renew'));
  const lastPayloadSignatureRef = useRef<string>('');

  useEffect(() => {
    if (!isOpen || !policy) return;
    const defaultStart = addCalendarDays(policy.endDate, 1);
    const defaultEnd = addCalendarDays(defaultStart, 364);
    const defaultRenewal = addCalendarDays(defaultEnd, -15);

    setStartDate(defaultStart);
    setEndDate(defaultEnd);
    setRenewalDate(defaultRenewal);
    setSumInsured(policy.sumInsured);
    setPremiumAmount(policy.premiumAmount);
    setPremiumFrequency(policy.premiumFrequency);
    setNotes('');
    setReinstateLapsed(false);
    setFieldErrors({});
    setApiError(null);
    setIsSubmitting(false);

    idempotencyKeyRef.current = generateIdempotencyKey('renew');
    lastPayloadSignatureRef.current = '';
  }, [isOpen, policy]);

  const previewOverlap = useMemo(() => {
    if (!policy || !startDate) return false;
    return startDate <= policy.endDate;
  }, [policy, startDate]);

  const previewGapDays = useMemo(() => {
    if (!policy || !startDate || startDate <= policy.endDate) return 0;
    return Math.max(0, diffDaysIso(policy.endDate, startDate) - 1);
  }, [policy, startDate]);

  if (!policy) return null;

  const isLapsed = policy.status === 'LAPSED';

  const validate = (): boolean => {
    const errors: Record<string, string> = {};
    if (!startDate) {
      errors.startDate = 'New term start date is required.';
    } else if (startDate <= policy.endDate) {
      errors.startDate = `Start date must be strictly after current term end date (${formatCalendarDate(policy.endDate)}) to prevent overlapping coverage.`;
    }

    if (!endDate) {
      errors.endDate = 'New term end date is required.';
    } else if (startDate && endDate < startDate) {
      errors.endDate = 'New term end date cannot be before start date.';
    }

    if (!renewalDate) {
      errors.renewalDate = 'New renewal date is required.';
    } else if (startDate && renewalDate < startDate) {
      errors.renewalDate = 'New renewal date cannot be before start date.';
    }

    if (sumInsured.trim() && (!MONEY_REGEX.test(sumInsured.trim()) || Number(sumInsured) < 0)) {
      errors.sumInsured = 'Enter a valid non-negative sum insured (up to 2 decimal places).';
    }
    if (
      premiumAmount.trim() &&
      (!MONEY_REGEX.test(premiumAmount.trim()) || Number(premiumAmount) <= 0)
    ) {
      errors.premiumAmount = 'Enter a positive premium amount (up to 2 decimal places).';
    }

    if (isLapsed && !reinstateLapsed) {
      errors.reinstateLapsed = 'Confirm reinstatement to renew a lapsed policy.';
    }

    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setApiError(null);

    if (!validate()) return;

    const payloadCore = {
      startDate,
      endDate,
      renewalDate,
      sumInsured: sumInsured.trim() || undefined,
      premiumAmount: premiumAmount.trim() || undefined,
      premiumFrequency,
      notes: notes.trim() || null,
      reinstateLapsed: isLapsed ? reinstateLapsed : false,
    };

    const sig = JSON.stringify(payloadCore);
    if (lastPayloadSignatureRef.current && lastPayloadSignatureRef.current !== sig) {
      idempotencyKeyRef.current = generateIdempotencyKey('renew');
    }
    lastPayloadSignatureRef.current = sig;

    const payload: RenewInsurancePolicyPayload = {
      ...payloadCore,
      idempotencyKey: idempotencyKeyRef.current,
    };

    setIsSubmitting(true);
    try {
      const result = await api.insurance.renewPolicy(policy.id, payload);
      const gapNote =
        result.gapDays > 0
          ? ` Coverage gap of ${result.gapDays} ${result.gapDays === 1 ? 'day' : 'days'} recorded.`
          : '';
      const message = result.deduplicated
        ? 'Policy renewal already processed for this submission.'
        : `Policy renewed into Term #${result.newTerm.termNumber} (${result.renewalType.toLowerCase()}).${gapNote}`;
      onSuccess(result, message);
      onClose();
    } catch (err: unknown) {
      setApiError(formatInsuranceApiError(err, 'Failed to renew insurance policy.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={isSubmitting ? () => {} : onClose}
      title={isLapsed ? 'Reinstate & Renew Policy' : 'Renew Insurance Policy'}
      description={`${policy.policyName} (${policy.policyNumber})`}
      maxWidth="lg"
    >
      <form onSubmit={handleSubmit} className="space-y-5 text-left" noValidate>
        {/* Current Term Reference */}
        <Card variant="subtle" padding="sm" radius="xl">
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <div>
              <span className="text-slate-500 dark:text-slate-400">Current Term Period:</span>{' '}
              <strong className="font-mono tabular-nums text-slate-900 dark:text-white">
                {formatCalendarDate(policy.startDate)} – {formatCalendarDate(policy.endDate)}
              </strong>
            </div>
            <div>
              <span className="text-slate-500 dark:text-slate-400">Earliest Non-Overlapping Start:</span>{' '}
              <strong className="font-mono tabular-nums text-violet-700 dark:text-violet-400">
                {formatCalendarDate(addCalendarDays(policy.endDate, 1))}
              </strong>
            </div>
          </div>
        </Card>

        {apiError && (
          <Card variant="error" padding="sm" radius="xl">
            <div className="flex items-start gap-2 text-xs text-rose-700 dark:text-rose-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
              <p>{apiError}</p>
            </div>
          </Card>
        )}

        {/* New Term Dates */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Input
            label="New Start Date *"
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            error={fieldErrors.startDate}
            required
          />
          <Input
            label="New End Date *"
            type="date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            error={fieldErrors.endDate}
            required
          />
          <Input
            label="New Renewal Date *"
            type="date"
            value={renewalDate}
            onChange={(e) => setRenewalDate(e.target.value)}
            error={fieldErrors.renewalDate}
            required
          />
        </div>

        {/* Live Overlap / Coverage Gap Notice */}
        {previewOverlap ? (
          <Card variant="error" padding="sm" radius="xl">
            <div className="flex items-start gap-2 text-xs text-rose-700 dark:text-rose-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
              <p>
                Overlapping policy terms are not allowed. Choose a start date strictly after{' '}
                <strong className="font-mono">{formatCalendarDate(policy.endDate)}</strong>.
              </p>
            </div>
          </Card>
        ) : previewGapDays > 0 ? (
          <Card variant="warning" padding="sm" radius="xl">
            <div className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-300">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
              <p>
                This renewal introduces a{' '}
                <strong className="font-mono tabular-nums">
                  {previewGapDays}-day coverage gap
                </strong>{' '}
                between the previous term end ({formatCalendarDate(policy.endDate)}) and the new
                term start ({formatCalendarDate(startDate)}). Original historical dates will be
                preserved.
              </p>
            </div>
          </Card>
        ) : null}

        {/* Coverage & Premium */}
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

        {/* Lapsed Reinstatement Confirmation */}
        {isLapsed && (
          <div className="space-y-1.5">
            <label className="flex items-start gap-2.5 p-3 rounded-xl border border-amber-200 dark:border-amber-500/30 bg-amber-50/70 dark:bg-amber-950/20 cursor-pointer">
              <input
                type="checkbox"
                checked={reinstateLapsed}
                onChange={(e) => setReinstateLapsed(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-violet-600 focus:ring-violet-500"
              />
              <span className="text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
                <strong>Confirm Lapsed Policy Reinstatement:</strong> This policy is currently
                marked as Lapsed. Renewing will create a new active term and reinstate the policy
                status to Active.
              </span>
            </label>
            {fieldErrors.reinstateLapsed && (
              <p className="text-xs font-medium text-rose-600 dark:text-rose-400">
                {fieldErrors.reinstateLapsed}
              </p>
            )}
          </div>
        )}

        {/* Notes */}
        <div className="space-y-1.5">
          <label
            htmlFor="renew-notes-textarea"
            className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400"
          >
            Renewal Notes
          </label>
          <textarea
            id="renew-notes-textarea"
            rows={2}
            maxLength={2000}
            placeholder="Optional notes for the new policy term (e.g., NCB discount, rider changes)..."
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full bg-white dark:bg-[#0F1118] border border-slate-200 dark:border-white/[0.08] hover:border-slate-300 dark:hover:border-white/[0.16] focus:border-violet-500/80 rounded-xl py-2.5 px-3.5 text-sm text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 transition-colors focus:outline-none focus:ring-2 focus:ring-violet-500/40"
          />
        </div>

        <div className="flex items-start gap-2 text-xs text-slate-500 dark:text-slate-400">
          <Info className="w-4 h-4 shrink-0 mt-0.5 text-slate-400" />
          <p>
            Renewing closes the previous term as Renewed and creates a new term without
            automatically recording a premium payment. Record your payment separately after paying
            the insurer.
          </p>
        </div>

        <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-200 dark:border-white/[0.08]">
          <Button type="button" variant="ghost" onClick={onClose} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button
            type="submit"
            isLoading={isSubmitting}
            disabled={isSubmitting || previewOverlap}
          >
            {isLapsed ? 'Reinstate & Renew' : 'Confirm Renewal'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};

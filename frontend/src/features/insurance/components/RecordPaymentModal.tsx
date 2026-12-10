import React, { useEffect, useRef, useState } from 'react';
import {
  InsurancePaymentMethod,
  InsurancePolicy,
  InsurancePolicyTerm,
  RecordInsurancePaymentPayload,
  RecordInsurancePaymentResult,
} from '../../../types/index.ts';
import { api } from '../../../services/api.ts';
import { Modal } from '../../../components/common/Modal.tsx';
import { Input } from '../../../components/common/Input.tsx';
import { Select } from '../../../components/common/Select.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Card } from '../../../components/common/Card.tsx';
import {
  INSURANCE_PAYMENT_METHOD_OPTIONS,
  formatCalendarDate,
  formatInsuranceApiError,
  generateIdempotencyKey,
  getTodayIsoDate,
} from './InsuranceDashboardSection.tsx';
import { AlertCircle, Info } from 'lucide-react';

interface RecordPaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  policy: InsurancePolicy | null;
  policies?: InsurancePolicy[];
  terms?: InsurancePolicyTerm[];
  onSuccess: (result: RecordInsurancePaymentResult, message: string) => void;
}

const MONEY_REGEX = /^\d+(\.\d{1,2})?$/;

export const RecordPaymentModal: React.FC<RecordPaymentModalProps> = ({
  isOpen,
  onClose,
  policy,
  policies = [],
  terms,
  onSuccess,
}) => {
  const eligiblePolicies = policies.filter((p) => p.isActive && p.status !== 'ARCHIVED');

  const [selectedPolicyId, setSelectedPolicyId] = useState('');
  const [policyTermId, setPolicyTermId] = useState('');
  const [paymentDate, setPaymentDate] = useState(getTodayIsoDate());
  const [amountPaid, setAmountPaid] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<InsurancePaymentMethod>('UPI');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [billingPeriodStart, setBillingPeriodStart] = useState('');
  const [billingPeriodEnd, setBillingPeriodEnd] = useState('');
  const [notes, setNotes] = useState('');

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [apiError, setApiError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Stable idempotency key per distinct submission attempt:
  // - Reused when retrying the exact same payload after a transient network error.
  // - Rotated automatically when form fields change or modal reopens, so legitimate
  //   same-day identical-amount payments are never blocked.
  const idempotencyKeyRef = useRef<string>(generateIdempotencyKey('pay'));
  const lastSubmissionSignatureRef = useRef<string>('');

  const activePolicy =
    policy || eligiblePolicies.find((p) => p.id === selectedPolicyId) || null;

  useEffect(() => {
    if (!isOpen) return;
    const initialPolicy = policy || eligiblePolicies[0] || null;
    setSelectedPolicyId(initialPolicy?.id || '');
    setPolicyTermId(initialPolicy?.currentTermId || '');
    setPaymentDate(getTodayIsoDate());
    setAmountPaid(initialPolicy?.premiumAmount || '');
    setPaymentMethod('UPI');
    setReferenceNumber('');
    setBillingPeriodStart('');
    setBillingPeriodEnd('');
    setNotes('');
    setFieldErrors({});
    setApiError(null);
    setIsSubmitting(false);

    idempotencyKeyRef.current = generateIdempotencyKey('pay');
    lastSubmissionSignatureRef.current = '';
  }, [isOpen, policy?.id]);

  const handleSelectPolicy = (nextPolicyId: string) => {
    setSelectedPolicyId(nextPolicyId);
    const chosen = eligiblePolicies.find((p) => p.id === nextPolicyId);
    if (chosen) {
      setAmountPaid(chosen.premiumAmount || '');
      setPolicyTermId(chosen.currentTermId || '');
    }
    idempotencyKeyRef.current = generateIdempotencyKey('pay');
    lastSubmissionSignatureRef.current = '';
  };

  const validate = (): boolean => {
    const errors: Record<string, string> = {};
    const targetId = policy?.id || selectedPolicyId;
    if (!targetId) {
      errors.policyId = 'Select a policy to record payment against.';
    }
    if (!paymentDate) {
      errors.paymentDate = 'Payment date is required.';
    }
    const amt = amountPaid.trim();
    if (!amt || !MONEY_REGEX.test(amt) || Number(amt) <= 0) {
      errors.amountPaid = 'Enter a valid positive amount (up to 2 decimal places).';
    }
    if (billingPeriodStart && billingPeriodEnd && billingPeriodEnd < billingPeriodStart) {
      errors.billingPeriodEnd = 'Billing period end cannot be before start date.';
    }
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setApiError(null);

    if (!validate()) return;

    const targetPolicyId = policy?.id || selectedPolicyId;
    const payloadCore = {
      paymentDate,
      amountPaid: amountPaid.trim(),
      paymentMethod,
      referenceNumber: referenceNumber.trim() || null,
      policyTermId: policyTermId || null,
      billingPeriodStart: billingPeriodStart || null,
      billingPeriodEnd: billingPeriodEnd || null,
      notes: notes.trim() || null,
    };

    const signature = `${targetPolicyId}::${JSON.stringify(payloadCore)}`;
    if (lastSubmissionSignatureRef.current && lastSubmissionSignatureRef.current !== signature) {
      idempotencyKeyRef.current = generateIdempotencyKey('pay');
    }
    lastSubmissionSignatureRef.current = signature;

    const payload: RecordInsurancePaymentPayload = {
      ...payloadCore,
      idempotencyKey: idempotencyKeyRef.current,
    };

    setIsSubmitting(true);
    try {
      const result = await api.insurance.recordPayment(targetPolicyId, payload);
      // Rotate key after confirmed success so a subsequent legitimate same-day payment gets a fresh key
      idempotencyKeyRef.current = generateIdempotencyKey('pay');
      lastSubmissionSignatureRef.current = '';
      onSuccess(
        result,
        result.deduplicated
          ? 'This premium payment was already recorded for this submission.'
          : 'Premium payment recorded successfully.'
      );
      onClose();
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      if (code === 'IDEMPOTENCY_KEY_CONFLICT') {
        idempotencyKeyRef.current = generateIdempotencyKey('pay');
        lastSubmissionSignatureRef.current = '';
      }
      setApiError(formatInsuranceApiError(err, 'Failed to record premium payment.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={isSubmitting ? () => {} : onClose}
      title="Record Premium Payment"
      description={
        activePolicy
          ? `${activePolicy.policyName} (${activePolicy.policyNumber})`
          : 'Record a paid insurance premium entry'
      }
      maxWidth="lg"
    >
      <form onSubmit={handleSubmit} className="space-y-4 text-left" noValidate>
        {apiError && (
          <Card variant="error" padding="sm" radius="xl">
            <div className="flex items-start gap-2 text-xs text-rose-700 dark:text-rose-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
              <p>{apiError}</p>
            </div>
          </Card>
        )}

        {/* Policy Selector (when opened without pre-selected policy) */}
        {!policy && (
          <Select
            label="Policy *"
            value={selectedPolicyId}
            onChange={(e) => handleSelectPolicy(e.target.value)}
            error={fieldErrors.policyId}
            options={
              eligiblePolicies.length > 0
                ? eligiblePolicies.map((p) => ({
                    value: p.id,
                    label: `${p.policyName} — ${p.provider} (${p.policyNumber})`,
                  }))
                : [{ value: '', label: 'No active policies available' }]
            }
          />
        )}

        {/* Optional Term Selector when historical terms are loaded */}
        {terms && terms.length > 1 && (
          <Select
            label="Apply Payment to Policy Term"
            value={policyTermId}
            onChange={(e) => setPolicyTermId(e.target.value)}
            options={terms.map((t) => ({
              value: t.id,
              label: `Term #${t.termNumber} (${formatCalendarDate(t.startDate)} – ${formatCalendarDate(t.endDate)}) — ${t.termStatus === 'ACTIVE' ? 'Current' : t.termStatus}`,
            }))}
          />
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Input
            label="Payment Date *"
            type="date"
            value={paymentDate}
            onChange={(e) => setPaymentDate(e.target.value)}
            error={fieldErrors.paymentDate}
            required
          />
          <Input
            label="Amount Paid *"
            type="number"
            step="0.01"
            min="0.01"
            placeholder="15000.00"
            value={amountPaid}
            onChange={(e) => setAmountPaid(e.target.value)}
            error={fieldErrors.amountPaid}
            required
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Select
            label="Payment Method *"
            value={paymentMethod}
            onChange={(e) => setPaymentMethod(e.target.value as InsurancePaymentMethod)}
            options={INSURANCE_PAYMENT_METHOD_OPTIONS}
          />
          <Input
            label="Reference / Transaction Number"
            placeholder="Optional (e.g., UTR / Receipt #)"
            value={referenceNumber}
            onChange={(e) => setReferenceNumber(e.target.value)}
            helperText="Unique per policy when provided (case-insensitive)"
            maxLength={150}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Input
            label="Billing Period Start (Optional)"
            type="date"
            value={billingPeriodStart}
            onChange={(e) => setBillingPeriodStart(e.target.value)}
          />
          <Input
            label="Billing Period End (Optional)"
            type="date"
            value={billingPeriodEnd}
            onChange={(e) => setBillingPeriodEnd(e.target.value)}
            error={fieldErrors.billingPeriodEnd}
          />
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="payment-notes-textarea"
            className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400"
          >
            Notes
          </label>
          <textarea
            id="payment-notes-textarea"
            rows={2}
            maxLength={1000}
            placeholder="Optional payment remarks..."
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full bg-white dark:bg-[#0F1118] border border-slate-200 dark:border-white/[0.08] hover:border-slate-300 dark:hover:border-white/[0.16] focus:border-violet-500/80 rounded-xl py-2.5 px-3.5 text-sm text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 transition-colors focus:outline-none focus:ring-2 focus:ring-violet-500/40"
          />
        </div>

        <div className="flex items-start gap-2 text-xs text-slate-500 dark:text-slate-400">
          <Info className="w-4 h-4 shrink-0 mt-0.5 text-slate-400" />
          <p>
            Recording a payment updates your payment ledger only and does not alter the
            policy&apos;s renewal date, term dates, or status. Multiple legitimate payments on the
            same day are supported.
          </p>
        </div>

        <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-200 dark:border-white/[0.08]">
          <Button type="button" variant="ghost" onClick={onClose} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button
            type="submit"
            isLoading={isSubmitting}
            disabled={isSubmitting || (!policy && eligiblePolicies.length === 0)}
          >
            Record Payment
          </Button>
        </div>
      </form>
    </Modal>
  );
};

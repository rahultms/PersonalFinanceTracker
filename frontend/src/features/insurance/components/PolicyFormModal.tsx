import React, { useEffect, useState } from 'react';
import {
  CreateInsurancePolicyPayload,
  InsuranceManualEditableStatus,
  InsurancePolicy,
  InsurancePolicyType,
  InsurancePremiumFrequency,
  UpdateInsurancePolicyPayload,
} from '../../../types/index.ts';
import { api } from '../../../services/api.ts';
import { Modal } from '../../../components/common/Modal.tsx';
import { Input } from '../../../components/common/Input.tsx';
import { Select } from '../../../components/common/Select.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Card } from '../../../components/common/Card.tsx';
import {
  INSURANCE_FREQUENCY_OPTIONS,
  INSURANCE_MANUAL_STATUS_OPTIONS,
  INSURANCE_POLICY_TYPE_OPTIONS,
  addCalendarDays,
  formatInsuranceApiError,
  getTodayIsoDate,
} from './InsuranceDashboardSection.tsx';
import { Lock, AlertCircle, FileEdit } from 'lucide-react';

interface PolicyFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  policy?: InsurancePolicy | null;
  onSuccess: (message: string) => void;
  onOpenAmendTerm?: (policy: InsurancePolicy) => void;
}

const MONEY_REGEX = /^\d+(\.\d{1,2})?$/;

export const PolicyFormModal: React.FC<PolicyFormModalProps> = ({
  isOpen,
  onClose,
  policy,
  onSuccess,
  onOpenAmendTerm,
}) => {
  const isEditing = Boolean(policy);
  const isTermLocked = Boolean(policy?.isCurrentTermLocked);

  const [policyName, setPolicyName] = useState('');
  const [provider, setProvider] = useState('');
  const [policyNumber, setPolicyNumber] = useState('');
  const [policyType, setPolicyType] = useState<InsurancePolicyType>('HEALTH');
  const [insuredMembers, setInsuredMembers] = useState('');
  const [sumInsured, setSumInsured] = useState('');
  const [premiumAmount, setPremiumAmount] = useState('');
  const [premiumFrequency, setPremiumFrequency] = useState<InsurancePremiumFrequency>('ANNUAL');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [renewalDate, setRenewalDate] = useState('');
  const [status, setStatus] = useState<InsuranceManualEditableStatus>('ACTIVE');
  const [nomineeName, setNomineeName] = useState('');
  const [nomineeRelation, setNomineeRelation] = useState('');
  const [nomineeContact, setNomineeContact] = useState('');
  const [notes, setNotes] = useState('');

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [apiError, setApiError] = useState<string | null>(null);
  const [isLockedByServer, setIsLockedByServer] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setFieldErrors({});
    setApiError(null);
    setIsLockedByServer(false);
    setIsSubmitting(false);

    if (policy) {
      setPolicyName(policy.policyName || '');
      setProvider(policy.provider || '');
      setPolicyNumber(policy.policyNumber || '');
      setPolicyType(policy.policyType);
      setInsuredMembers(policy.insuredMembers || '');
      setSumInsured(policy.sumInsured || '');
      setPremiumAmount(policy.premiumAmount || '');
      setPremiumFrequency(policy.premiumFrequency);
      setStartDate(policy.startDate || '');
      setEndDate(policy.endDate || '');
      setRenewalDate(policy.renewalDate || '');
      setStatus(
        policy.status === 'ARCHIVED'
          ? policy.archivedFromStatus || 'ACTIVE'
          : policy.status
      );
      setNomineeName(policy.nomineeName || '');
      setNomineeRelation(policy.nomineeRelation || '');
      setNomineeContact(policy.nomineeContact || '');
      setNotes(policy.notes || '');
    } else {
      const today = getTodayIsoDate();
      const defaultEnd = addCalendarDays(today, 364);
      const defaultRenewal = addCalendarDays(defaultEnd, -15);
      setPolicyName('');
      setProvider('');
      setPolicyNumber('');
      setPolicyType('HEALTH');
      setInsuredMembers('');
      setSumInsured('');
      setPremiumAmount('');
      setPremiumFrequency('ANNUAL');
      setStartDate(today);
      setEndDate(defaultEnd);
      setRenewalDate(defaultRenewal);
      setStatus('ACTIVE');
      setNomineeName('');
      setNomineeRelation('');
      setNomineeContact('');
      setNotes('');
    }
  }, [isOpen, policy]);

  const validate = (): boolean => {
    const errors: Record<string, string> = {};
    if (!policyName.trim()) errors.policyName = 'Policy name is required.';
    if (!provider.trim()) errors.provider = 'Provider / insurer is required.';
    if (!policyNumber.trim()) errors.policyNumber = 'Policy number is required.';

    if (!isEditing || !isTermLocked) {
      const sumTrim = sumInsured.trim();
      if (!sumTrim || !MONEY_REGEX.test(sumTrim) || Number(sumTrim) < 0) {
        errors.sumInsured = 'Enter a valid non-negative amount (up to 2 decimal places).';
      }
      const premTrim = premiumAmount.trim();
      if (!premTrim || !MONEY_REGEX.test(premTrim) || Number(premTrim) <= 0) {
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
    }

    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setApiError(null);
    setIsLockedByServer(false);

    if (!validate()) return;

    setIsSubmitting(true);
    try {
      if (!isEditing) {
        const payload: CreateInsurancePolicyPayload = {
          policyName: policyName.trim(),
          provider: provider.trim(),
          policyNumber: policyNumber.trim(),
          policyType,
          insuredMembers: insuredMembers.trim() || null,
          sumInsured: sumInsured.trim(),
          premiumAmount: premiumAmount.trim(),
          premiumFrequency,
          startDate,
          endDate,
          renewalDate,
          status,
          nomineeName: nomineeName.trim() || null,
          nomineeRelation: nomineeRelation.trim() || null,
          nomineeContact: nomineeContact.trim() || null,
          notes: notes.trim() || null,
        };
        await api.insurance.createPolicy(payload);
        onSuccess('Insurance policy created with initial Term #1.');
        onClose();
      } else if (policy) {
        const payload: UpdateInsurancePolicyPayload = {
          policyName: policyName.trim(),
          provider: provider.trim(),
          policyNumber: policyNumber.trim(),
          policyType,
          insuredMembers: insuredMembers.trim() || null,
          nomineeName: nomineeName.trim() || null,
          nomineeRelation: nomineeRelation.trim() || null,
          nomineeContact: nomineeContact.trim() || null,
          notes: notes.trim() || null,
        };

        if (policy.status !== 'ARCHIVED') {
          payload.status = status;
        }

        // Only send protected term fields when the current term has no payments recorded
        if (!isTermLocked) {
          payload.sumInsured = sumInsured.trim();
          payload.premiumAmount = premiumAmount.trim();
          payload.premiumFrequency = premiumFrequency;
          payload.startDate = startDate;
          payload.endDate = endDate;
          payload.renewalDate = renewalDate;
        }

        await api.insurance.updatePolicy(policy.id, payload);
        onSuccess(
          isTermLocked
            ? 'Policy metadata updated successfully.'
            : 'Insurance policy updated successfully.'
        );
        onClose();
      }
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      if (code === 'TERM_LOCKED_AFTER_PAYMENTS') {
        setIsLockedByServer(true);
      }
      setApiError(
        formatInsuranceApiError(
          err,
          isEditing ? 'Failed to update insurance policy.' : 'Failed to create insurance policy.'
        )
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={isSubmitting ? () => {} : onClose}
      title={isEditing ? 'Edit Insurance Policy' : 'Add Insurance Policy'}
      description={
        isEditing
          ? isTermLocked
            ? 'Edit policy metadata and nominee details. Financial & date terms require an audited amendment.'
            : 'Update policy details and current term fields.'
          : 'Creates your insurance policy and initial Term #1 automatically.'
      }
      maxWidth="xl"
    >
      <form onSubmit={handleSubmit} className="space-y-5 text-left" noValidate>
        {apiError && (
          <Card variant="error" padding="sm" radius="xl">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
              <div className="text-xs text-rose-700 dark:text-rose-300 space-y-2 flex-1">
                <p>{apiError}</p>
                {isLockedByServer && policy && onOpenAmendTerm && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      onClose();
                      onOpenAmendTerm(policy);
                    }}
                    leftIcon={<FileEdit className="w-3.5 h-3.5" />}
                  >
                    Amend Current Term Instead
                  </Button>
                )}
              </div>
            </div>
          </Card>
        )}

        {/* Section 1: Policy Metadata */}
        <div className="space-y-4">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Policy Metadata
          </h4>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input
              label="Policy Name *"
              placeholder="e.g., Family Health Shield"
              value={policyName}
              onChange={(e) => setPolicyName(e.target.value)}
              error={fieldErrors.policyName}
              maxLength={150}
              required
            />
            <Input
              label="Provider / Insurer *"
              placeholder="e.g., HDFC ERGO, LIC"
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
              error={fieldErrors.provider}
              maxLength={150}
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Input
              label="Policy Number *"
              placeholder="e.g., POL-2026-001"
              value={policyNumber}
              onChange={(e) => setPolicyNumber(e.target.value)}
              error={fieldErrors.policyNumber}
              maxLength={100}
              required
            />
            <Select
              label="Policy Type *"
              value={policyType}
              onChange={(e) => setPolicyType(e.target.value as InsurancePolicyType)}
              options={INSURANCE_POLICY_TYPE_OPTIONS}
            />
            <Select
              label="Stored Status"
              value={status}
              onChange={(e) => setStatus(e.target.value as InsuranceManualEditableStatus)}
              options={INSURANCE_MANUAL_STATUS_OPTIONS}
              disabled={policy?.status === 'ARCHIVED'}
            />
          </div>

          <Input
            label="Insured Members"
            placeholder="e.g., Self, Spouse, Parents"
            value={insuredMembers}
            onChange={(e) => setInsuredMembers(e.target.value)}
            maxLength={500}
          />
        </div>

        {/* Section 2: Coverage, Premium & Term Dates */}
        <div className="space-y-4 pt-4 border-t border-slate-200/80 dark:border-white/[0.07]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Coverage &amp; Current Term Details
            </h4>
            {isEditing && isTermLocked && policy && onOpenAmendTerm && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  onClose();
                  onOpenAmendTerm(policy);
                }}
                leftIcon={<FileEdit className="w-3.5 h-3.5" />}
              >
                Amend Current Term
              </Button>
            )}
          </div>

          {isEditing && isTermLocked && (
            <Card variant="warning" padding="sm" radius="xl">
              <div className="flex items-start gap-2.5 text-xs text-amber-800 dark:text-amber-300">
                <Lock className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                <p className="leading-relaxed">
                  Coverage, premium, and date fields are locked on direct edit because{' '}
                  <strong>{policy?.currentTermPaymentCount}</strong>{' '}
                  {policy?.currentTermPaymentCount === 1 ? 'payment is' : 'payments are'} recorded
                  for the current term. Use <strong>Amend Current Term</strong> to update them with
                  an audit reason.
                </p>
              </div>
            </Card>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Input
              label="Sum Insured *"
              type="number"
              step="0.01"
              min="0"
              placeholder="1000000"
              value={sumInsured}
              onChange={(e) => setSumInsured(e.target.value)}
              error={fieldErrors.sumInsured}
              disabled={isEditing && isTermLocked}
              required
            />
            <Input
              label="Premium Amount *"
              type="number"
              step="0.01"
              min="0.01"
              placeholder="18500"
              value={premiumAmount}
              onChange={(e) => setPremiumAmount(e.target.value)}
              error={fieldErrors.premiumAmount}
              disabled={isEditing && isTermLocked}
              required
            />
            <Select
              label="Premium Frequency *"
              value={premiumFrequency}
              onChange={(e) => setPremiumFrequency(e.target.value as InsurancePremiumFrequency)}
              options={INSURANCE_FREQUENCY_OPTIONS}
              disabled={isEditing && isTermLocked}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Input
              label="Term Start Date *"
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              error={fieldErrors.startDate}
              disabled={isEditing && isTermLocked}
              required
            />
            <Input
              label="Term End Date *"
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              error={fieldErrors.endDate}
              disabled={isEditing && isTermLocked}
              required
            />
            <Input
              label="Policy Renewal Date *"
              type="date"
              value={renewalDate}
              onChange={(e) => setRenewalDate(e.target.value)}
              error={fieldErrors.renewalDate}
              helperText="Policy term renewal deadline (not installment due date)"
              disabled={isEditing && isTermLocked}
              required
            />
          </div>
        </div>

        {/* Section 3: Nominee & Notes */}
        <div className="space-y-4 pt-4 border-t border-slate-200/80 dark:border-white/[0.07]">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Nominee &amp; Notes
          </h4>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Input
              label="Nominee Name"
              placeholder="Optional"
              value={nomineeName}
              onChange={(e) => setNomineeName(e.target.value)}
              maxLength={150}
            />
            <Input
              label="Nominee Relation"
              placeholder="e.g., Spouse, Parent"
              value={nomineeRelation}
              onChange={(e) => setNomineeRelation(e.target.value)}
              maxLength={100}
            />
            <Input
              label="Nominee Contact"
              placeholder="Phone or email"
              value={nomineeContact}
              onChange={(e) => setNomineeContact(e.target.value)}
              maxLength={100}
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="policy-notes-textarea"
              className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400"
            >
              Notes
            </label>
            <textarea
              id="policy-notes-textarea"
              rows={3}
              maxLength={2000}
              placeholder="Riders, deductibles, claim helpline, or agent contact..."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full bg-white dark:bg-[#0F1118] border border-slate-200 dark:border-white/[0.08] hover:border-slate-300 dark:hover:border-white/[0.16] focus:border-violet-500/80 rounded-xl py-2.5 px-3.5 text-sm text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 transition-colors focus:outline-none focus:ring-2 focus:ring-violet-500/40"
            />
          </div>
        </div>

        {/* Actions */}
        <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-200 dark:border-white/[0.08]">
          <Button type="button" variant="ghost" onClick={onClose} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button type="submit" isLoading={isSubmitting} disabled={isSubmitting}>
            {isEditing
              ? isTermLocked
                ? 'Save Metadata'
                : 'Save Changes'
              : 'Create Policy'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};

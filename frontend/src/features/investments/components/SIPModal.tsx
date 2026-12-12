import React, { useState, useEffect, useMemo } from 'react';
import {
  InvestmentAccount,
  InvestmentInstrument,
  InvestmentInstrumentType,
  Account,
  SIPPlan,
  SIPFrequency,
} from '../../../types/index.ts';
import { Modal } from '../../../components/common/Modal.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Input } from '../../../components/common/Input.tsx';
import { Select } from '../../../components/common/Select.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { api } from '../../../services/api.ts';
import {
  getIndiaTodayDateParts,
  buildSipModalEntityOptions,
} from '../utils/sipUiUtils.ts';
import { Plus, RefreshCw, AlertCircle } from 'lucide-react';

interface SIPModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  sipToEdit?: SIPPlan | null;
  defaultInvestmentAccountId?: string;
  defaultInstrumentId?: string;
}

const INSTRUMENT_TYPES: { value: InvestmentInstrumentType; label: string }[] = [
  { value: 'MUTUAL_FUND', label: 'Mutual Fund' },
  { value: 'STOCK', label: 'Stock / Equity' },
  { value: 'ETF', label: 'ETF (Exchange Traded Fund)' },
  { value: 'GOLD', label: 'Gold / Precious Metal' },
  { value: 'SGB', label: 'Sovereign Gold Bond' },
  { value: 'OTHER', label: 'Other' },
];

export const SIPModal: React.FC<SIPModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  sipToEdit,
  defaultInvestmentAccountId,
  defaultInstrumentId,
}) => {
  const initialIstDate = useMemo(() => getIndiaTodayDateParts(), []);

  const [investmentAccountId, setInvestmentAccountId] = useState(defaultInvestmentAccountId || '');
  const [instrumentId, setInstrumentId] = useState(defaultInstrumentId || '');
  const [sourceAccountId, setSourceAccountId] = useState('');
  const [amount, setAmount] = useState('5000');
  const [frequency, setFrequency] = useState<SIPFrequency>('MONTHLY');
  const [dayOfMonth, setDayOfMonth] = useState<number>(initialIstDate.dayOfMonth);
  const [startDate, setStartDate] = useState(initialIstDate.isoDate);
  const [endDate, setEndDate] = useState('');
  const [notes, setNotes] = useState('');

  // Creation of new instrument inline
  const [isCreatingInstrument, setIsCreatingInstrument] = useState(false);
  const [newInstName, setNewInstName] = useState('');
  const [newInstType, setNewInstType] = useState<InvestmentInstrumentType>('MUTUAL_FUND');
  const [newInstSymbol, setNewInstSymbol] = useState('');

  // Raw loaded entities (filtered per Create vs Edit rules below)
  const [accounts, setAccounts] = useState<InvestmentAccount[]>([]);
  const [instruments, setInstruments] = useState<InvestmentInstrument[]>([]);
  const [bankAccounts, setBankAccounts] = useState<Account[]>([]);

  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const { success, error } = useToast();

  const isEditMode = Boolean(sipToEdit);
  const isTerminalEdit =
    sipToEdit?.status === 'CANCELLED' || sipToEdit?.status === 'COMPLETED';

  const accountOptions = useMemo(
    () =>
      buildSipModalEntityOptions({
        mode: isEditMode ? 'edit' : 'create',
        entities: accounts,
        formatActiveLabel: (acc) => `${acc.name} (${acc.platform || acc.accountType})`,
        linkedId: sipToEdit?.investmentAccountId,
        linkedFallbackName: sipToEdit?.accountName,
      }),
    [accounts, isEditMode, sipToEdit?.investmentAccountId, sipToEdit?.accountName]
  );

  const bankAccountOptions = useMemo(
    () =>
      buildSipModalEntityOptions({
        mode: isEditMode ? 'edit' : 'create',
        entities: bankAccounts,
        formatActiveLabel: (bank) => `${bank.name} (₹${bank.currentBalance || '0.00'})`,
        linkedId: sipToEdit?.sourceAccountId,
        linkedFallbackName: sipToEdit?.sourceAccountName,
      }),
    [bankAccounts, isEditMode, sipToEdit?.sourceAccountId, sipToEdit?.sourceAccountName]
  );

  const instrumentOptions = useMemo(
    () =>
      buildSipModalEntityOptions({
        mode: isEditMode ? 'edit' : 'create',
        entities: instruments,
        formatActiveLabel: (inst) => `${inst.name} (${inst.symbol || inst.instrumentType})`,
        linkedId: sipToEdit?.instrumentId,
        linkedFallbackName: sipToEdit?.instrumentName,
      }),
    [instruments, isEditMode, sipToEdit?.instrumentId, sipToEdit?.instrumentName]
  );

  const loadDependencies = async () => {
    setIsLoading(true);
    try {
      const includeInactive = Boolean(sipToEdit);
      const [accs, insts, banks] = await Promise.all([
        api.investments.getAccounts(includeInactive),
        api.investments.getInstruments({ includeInactive }),
        api.accounts.getAll(),
      ]);

      const safeAccounts = accs || [];
      const safeInstruments = insts || [];
      const safeBanks = banks || [];

      setAccounts(safeAccounts);
      setInstruments(safeInstruments);
      setBankAccounts(safeBanks);

      if (sipToEdit) {
        const startDateStr = sipToEdit.startDate ? sipToEdit.startDate.split('T')[0] : '';
        const parsedDay = startDateStr ? parseInt(startDateStr.split('-')[2], 10) : NaN;
        const istToday = getIndiaTodayDateParts();

        setInvestmentAccountId(sipToEdit.investmentAccountId);
        setInstrumentId(sipToEdit.instrumentId);
        setSourceAccountId(sipToEdit.sourceAccountId || '');
        setAmount(sipToEdit.amount || '5000');
        setFrequency(sipToEdit.frequency || 'MONTHLY');
        setDayOfMonth(
          sipToEdit.dayOfMonth || (Number.isFinite(parsedDay) ? parsedDay : istToday.dayOfMonth)
        );
        setStartDate(startDateStr);
        setEndDate(sipToEdit.endDate ? sipToEdit.endDate.split('T')[0] : '');
        setNotes(sipToEdit.notes || '');
      } else {
        const activeAccounts = safeAccounts.filter((a) => a.isActive !== false);
        const activeInstruments = safeInstruments.filter((i) => i.isActive !== false);
        const activeBanks = safeBanks.filter((b) => b.isActive !== false);
        const istToday = getIndiaTodayDateParts();

        setInvestmentAccountId(
          defaultInvestmentAccountId && activeAccounts.some((a) => a.id === defaultInvestmentAccountId)
            ? defaultInvestmentAccountId
            : activeAccounts.length > 0
              ? activeAccounts[0].id
              : ''
        );
        setInstrumentId(
          defaultInstrumentId && activeInstruments.some((i) => i.id === defaultInstrumentId)
            ? defaultInstrumentId
            : activeInstruments.length > 0
              ? activeInstruments[0].id
              : ''
        );
        setSourceAccountId(activeBanks.length > 0 ? activeBanks[0].id : '');
        setAmount('5000');
        setFrequency('MONTHLY');
        setDayOfMonth(istToday.dayOfMonth);
        setStartDate(istToday.isoDate);
        setEndDate('');
        setNotes('');
      }
    } catch (err: any) {
      error('Failed to load accounts & instruments');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setErrorMsg(null);
      setIsCreatingInstrument(false);
      setNewInstName('');
      setNewInstType('MUTUAL_FUND');
      setNewInstSymbol('');
      loadDependencies();
    }
  }, [isOpen, sipToEdit, defaultInvestmentAccountId, defaultInstrumentId]);

  const handleCreateInstrument = async () => {
    if (!newInstName.trim()) {
      setErrorMsg('Instrument name is required');
      return;
    }
    try {
      const created = await api.investments.createInstrument({
        name: newInstName.trim(),
        instrumentType: newInstType,
        symbol: newInstSymbol.trim() || undefined,
      });
      success(`Instrument "${created.name}" created!`);
      setInstruments((prev) => [created, ...prev]);
      setInstrumentId(created.id);
      setIsCreatingInstrument(false);
      setNewInstName('');
      setNewInstSymbol('');
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to create instrument');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (isTerminalEdit) {
      setErrorMsg('Completed or cancelled SIP plans cannot be edited.');
      return;
    }

    if (!investmentAccountId) {
      setErrorMsg('Please select a target investment account');
      return;
    }

    if (!sourceAccountId) {
      setErrorMsg('Please select an active source bank account');
      return;
    }

    if (!instrumentId) {
      setErrorMsg('Please select an instrument / fund for the SIP');
      return;
    }

    const numAmount = parseFloat(amount);
    if (isNaN(numAmount) || numAmount <= 0) {
      setErrorMsg('Please specify a valid SIP installment amount greater than 0');
      return;
    }

    if (dayOfMonth < 1 || dayOfMonth > 31) {
      setErrorMsg('Day of month must be between 1 and 31');
      return;
    }

    if (!startDate) {
      setErrorMsg('Please select a valid start date');
      return;
    }

    if (endDate && new Date(endDate) < new Date(startDate)) {
      setErrorMsg('End date cannot be earlier than start date');
      return;
    }

    setIsSaving(true);
    try {
      const payload: any = {
        investmentAccountId,
        instrumentId,
        sourceAccountId: sourceAccountId || null,
        amount: numAmount.toFixed(2),
        frequency,
        startDate: new Date(startDate).toISOString(),
        dayOfMonth: Number(dayOfMonth),
        endDate: endDate ? new Date(endDate).toISOString() : null,
        notes: notes.trim() || null,
      };

      if (sipToEdit) {
        await api.investments.updateSIP(sipToEdit.id, payload);
        success('SIP Plan updated successfully!');
      } else {
        await api.investments.createSIP(payload);
        success('SIP Plan scheduled successfully!');
      }

      onSuccess();
      onClose();
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to save SIP plan');
    } finally {
      setIsSaving(false);
    }
  };

  const missingCreateEntities =
    !isEditMode &&
    !isLoading &&
    (accountOptions.length === 0 ||
      bankAccountOptions.length === 0 ||
      (!isCreatingInstrument && instrumentOptions.length === 0));

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={sipToEdit ? 'Edit SIP Plan' : 'Schedule New SIP (Recurring Investment)'}
      size="lg"
    >
      <form onSubmit={handleSubmit} className="space-y-4 pt-2">
        {errorMsg && (
          <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/25 text-rose-700 dark:text-rose-300 text-xs flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-600 dark:text-rose-400 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Investment Account & Source Bank Account */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1">
            <Select
              label="Investment Account / Demat"
              value={investmentAccountId}
              onChange={(e) => setInvestmentAccountId(e.target.value)}
              disabled={isLoading || isSaving || isTerminalEdit}
              required
            >
              <option value="">Select Investment Account</option>
              {accountOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </Select>
            {!isEditMode && !isLoading && accountOptions.length === 0 && (
              <p className="text-[11px] text-amber-600 dark:text-amber-400">
                No active investment accounts available. Create or activate one first.
              </p>
            )}
          </div>

          <div className="space-y-1">
            <Select
              label="Source Bank Account (Auto-Deduction)"
              value={sourceAccountId}
              onChange={(e) => setSourceAccountId(e.target.value)}
              disabled={isLoading || isSaving || isTerminalEdit}
              required
            >
              <option value="">Select Source Bank Account</option>
              {bankAccountOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </Select>
            {!isEditMode && !isLoading && bankAccountOptions.length === 0 && (
              <p className="text-[11px] text-amber-600 dark:text-amber-400">
                No active bank accounts available. Create or activate a bank account first.
              </p>
            )}
          </div>
        </div>

        {/* Instrument Selector */}
        {!isCreatingInstrument ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Investment Instrument / Fund
              </label>
              {!isTerminalEdit && (
                <button
                  type="button"
                  onClick={() => setIsCreatingInstrument(true)}
                  className="text-[11px] font-medium text-violet-600 dark:text-violet-400 hover:text-violet-700 dark:hover:text-violet-300 flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> Add New Fund/Stock
                </button>
              )}
            </div>
            <Select
              value={instrumentId}
              onChange={(e) => setInstrumentId(e.target.value)}
              disabled={isLoading || isSaving || isTerminalEdit}
              required
            >
              <option value="">Select Mutual Fund or Stock</option>
              {instrumentOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </Select>
            {!isEditMode && !isLoading && instrumentOptions.length === 0 && (
              <p className="text-[11px] text-amber-600 dark:text-amber-400">
                No active instruments found. Click "Add New Fund/Stock" above to create one.
              </p>
            )}
          </div>
        ) : (
          <div className="p-3.5 rounded-xl bg-violet-50/80 dark:bg-violet-950/20 border border-violet-200 dark:border-violet-500/20 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-violet-900 dark:text-violet-200">
                New Instrument Details
              </span>
              <button
                type="button"
                onClick={() => setIsCreatingInstrument(false)}
                className="text-[11px] text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-white"
              >
                Cancel
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <Input
                label="Name"
                placeholder="e.g. Parag Parikh Flexi Cap"
                value={newInstName}
                onChange={(e) => setNewInstName(e.target.value)}
                required
              />
              <Select
                label="Type"
                value={newInstType}
                onChange={(e) => setNewInstType(e.target.value as any)}
              >
                {INSTRUMENT_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </Select>
              <Input
                label="Symbol / Ticker"
                placeholder="e.g. PPFAS"
                value={newInstSymbol}
                onChange={(e) => setNewInstSymbol(e.target.value)}
              />
            </div>
            <Button
              type="button"
              size="sm"
              onClick={handleCreateInstrument}
              className="w-full bg-violet-600 hover:bg-violet-500"
            >
              Save & Select Instrument
            </Button>
          </div>
        )}

        {/* SIP Amount & Frequency */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Input
            label="Recurring Amount (₹)"
            type="number"
            step="0.01"
            min="1"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            disabled={isSaving || isTerminalEdit}
            required
          />

          <Select
            label="Frequency"
            value={frequency}
            onChange={(e) => setFrequency(e.target.value as SIPFrequency)}
            disabled={isSaving || isTerminalEdit}
          >
            <option value="MONTHLY">Monthly</option>
            <option value="QUARTERLY">Quarterly</option>
          </Select>

          <Input
            label="Day of Month (1 - 31)"
            type="number"
            min="1"
            max="31"
            value={String(dayOfMonth)}
            onChange={(e) => setDayOfMonth(parseInt(e.target.value, 10) || 1)}
            disabled={isSaving || isTerminalEdit}
            required
          />
        </div>

        {/* Start Date & End Date */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Input
            label="Start Date (First Installment)"
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            disabled={isSaving || isTerminalEdit}
            required
          />

          <Input
            label="End Date (Optional / Perpetual)"
            type="date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            disabled={isSaving || isTerminalEdit}
          />
        </div>

        {/* Notes */}
        <Input
          label="Notes / Tag (Optional)"
          placeholder="e.g. Retirement wealth goal SIP"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          disabled={isSaving || isTerminalEdit}
        />

        <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200 dark:border-white/[0.07]">
          <Button type="button" variant="ghost" onClick={onClose} disabled={isSaving}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={isSaving || isLoading || isTerminalEdit || missingCreateEntities}
            leftIcon={isSaving ? <RefreshCw className="w-4 h-4 animate-spin" /> : undefined}
            className="bg-violet-600 hover:bg-violet-500"
          >
            {isSaving ? 'Saving...' : sipToEdit ? 'Update SIP Plan' : 'Schedule SIP Plan'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};

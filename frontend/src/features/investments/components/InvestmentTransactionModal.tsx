import React, { useState, useEffect } from 'react';
import {
  InvestmentAccount,
  InvestmentInstrument,
  InvestmentTransactionType,
  InvestmentInstrumentType,
  Account,
} from '../../../types/index.ts';
import { Modal } from '../../../components/common/Modal.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Input } from '../../../components/common/Input.tsx';
import { Select } from '../../../components/common/Select.tsx';
import { Card } from '../../../components/common/Card.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { api } from '../../../services/api.ts';
import { formatCurrency } from '../../../utils/formatters.ts';
import { Plus, ArrowDownLeft, ArrowUpRight, Coins, Percent, Receipt, AlertCircle } from 'lucide-react';

interface InvestmentTransactionModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  defaultType?: InvestmentTransactionType;
  defaultInvestmentAccountId?: string;
  defaultInstrumentId?: string;
}

const INSTRUMENT_TYPES: { value: InvestmentInstrumentType; label: string }[] = [
  { value: 'STOCK', label: 'Stock / Equity' },
  { value: 'MUTUAL_FUND', label: 'Mutual Fund' },
  { value: 'ETF', label: 'ETF (Exchange Traded Fund)' },
  { value: 'GOLD', label: 'Gold / Precious Metal' },
  { value: 'SGB', label: 'Sovereign Gold Bond (SGB)' },
  { value: 'FD', label: 'Fixed Deposit (FD)' },
  { value: 'RD', label: 'Recurring Deposit (RD)' },
  { value: 'BOND', label: 'Bond / Debenture' },
  { value: 'OTHER', label: 'Other Asset' },
];

export const InvestmentTransactionModal: React.FC<InvestmentTransactionModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  defaultType = 'BUY',
  defaultInvestmentAccountId,
  defaultInstrumentId,
}) => {
  // Form State
  const [txType, setTxType] = useState<InvestmentTransactionType>(defaultType);
  const [investmentAccountId, setInvestmentAccountId] = useState(defaultInvestmentAccountId || '');
  const [instrumentId, setInstrumentId] = useState(defaultInstrumentId || '');
  const [bankAccountId, setBankAccountId] = useState('');
  const [transactionDate, setTransactionDate] = useState(new Date().toISOString().split('T')[0]);
  const [quantity, setQuantity] = useState('1');
  const [price, setPrice] = useState('0');
  const [fees, setFees] = useState('0');
  const [taxes, setTaxes] = useState('0');
  const [amount, setAmount] = useState('0'); // For Dividend / Interest / Fee
  const [notes, setNotes] = useState('');

  // Inline Instrument Creation
  const [isCreatingNewInstrument, setIsCreatingNewInstrument] = useState(false);
  const [newInstrumentName, setNewInstrumentName] = useState('');
  const [newInstrumentSymbol, setNewInstrumentSymbol] = useState('');
  const [newInstrumentExchange, setNewInstrumentExchange] = useState('NSE');
  const [newInstrumentIsin, setNewInstrumentIsin] = useState('');
  const [newInstrumentType, setNewInstrumentType] = useState<InvestmentInstrumentType>('STOCK');
  const [newInstrumentAssetClass, setNewInstrumentAssetClass] = useState('Equity');
  const [newInstrumentCategory, setNewInstrumentCategory] = useState('Large Cap');

  // Loaded Options
  const [investmentAccounts, setInvestmentAccounts] = useState<InvestmentAccount[]>([]);
  const [instruments, setInstruments] = useState<InvestmentInstrument[]>([]);
  const [bankAccounts, setBankAccounts] = useState<Account[]>([]);
  const [isLoadingOptions, setIsLoadingOptions] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const { success, error } = useToast();

  useEffect(() => {
    if (isOpen) {
      setTxType(defaultType);
      setInvestmentAccountId(defaultInvestmentAccountId || '');
      setInstrumentId(defaultInstrumentId || '');
      setTransactionDate(new Date().toISOString().split('T')[0]);
      setQuantity('1');
      setPrice('0');
      setFees('0');
      setTaxes('0');
      setAmount('0');
      setNotes('');
      setIsCreatingNewInstrument(false);
      setNewInstrumentName('');
      setNewInstrumentSymbol('');
      setNewInstrumentExchange('NSE');
      setNewInstrumentIsin('');
      setNewInstrumentType('STOCK');
      setNewInstrumentAssetClass('Equity');
      setNewInstrumentCategory('Large Cap');
      loadOptions(defaultInvestmentAccountId, defaultInstrumentId);
    }
  }, [isOpen, defaultType, defaultInvestmentAccountId, defaultInstrumentId]);

  const loadOptions = async (initialAccountId?: string, initialInstrumentId?: string) => {
    setIsLoadingOptions(true);
    try {
      const [accs, instrs, banks] = await Promise.all([
        api.investments.getAccounts(false), // active only
        api.investments.getInstruments({ includeInactive: false }),
        api.accounts.getAll(),
      ]);
      setInvestmentAccounts(accs || []);
      setInstruments(instrs || []);
      setBankAccounts(banks || []);

      if (!initialAccountId && accs && accs.length > 0) {
        setInvestmentAccountId(accs[0].id);
      }
      if (!initialInstrumentId && instrs && instrs.length > 0) {
        setInstrumentId(instrs[0].id);
      }
      if (banks && banks.length > 0) {
        setBankAccountId((prev) =>
          prev && banks.some((b) => b.id === prev) ? prev : banks[0].id
        );
      } else {
        setBankAccountId('');
      }
    } catch (err: any) {
      error('Failed to load accounts & instruments');
    } finally {
      setIsLoadingOptions(false);
    }
  };

  // Live calculated gross and net amounts
  const calculateTotals = () => {
    const q = parseFloat(quantity) || 0;
    const p = parseFloat(price) || 0;
    const f = parseFloat(fees) || 0;
    const t = parseFloat(taxes) || 0;
    const directAmt = parseFloat(amount) || 0;

    if (txType === 'BUY') {
      const gross = q * p;
      const net = gross + f + t;
      return { gross, net, cashImpact: -net, label: 'Deducted from Bank' };
    }
    if (txType === 'SELL') {
      const gross = q * p;
      const net = Math.max(0, gross - f - t);
      return { gross, net, cashImpact: net, label: 'Credited to Bank' };
    }
    if (txType === 'DIVIDEND' || txType === 'INTEREST') {
      return { gross: directAmt, net: directAmt, cashImpact: directAmt, label: 'Credited to Bank' };
    }
    if (txType === 'FEE') {
      return { gross: directAmt, net: directAmt, cashImpact: -directAmt, label: 'Deducted from Bank' };
    }
    return { gross: 0, net: 0, cashImpact: 0, label: 'No Cash Impact' };
  };

  const totals = calculateTotals();

  const handleCreateInstrumentInline = async () => {
    if (!newInstrumentName.trim()) {
      error('Instrument name is required');
      return null;
    }
    try {
      const created = await api.investments.createInstrument({
        name: newInstrumentName.trim(),
        symbol: newInstrumentSymbol.trim() ? newInstrumentSymbol.trim().toUpperCase() : null,
        exchange: ['STOCK', 'ETF'].includes(newInstrumentType) && newInstrumentExchange ? newInstrumentExchange : null,
        isin: newInstrumentIsin.trim() ? newInstrumentIsin.trim().toUpperCase() : null,
        instrumentType: newInstrumentType,
        assetClass: newInstrumentAssetClass || undefined,
        category: newInstrumentCategory || undefined,
        currency: 'INR',
      });
      setInstruments((prev) => {
        const exists = prev.some((i) => i.id === created.id);
        return exists ? prev : [...prev, created];
      });
      setInstrumentId(created.id);
      setIsCreatingNewInstrument(false);
      
      const alreadyExisted = instruments.some((i) => i.id === created.id);
      if (alreadyExisted) {
        success(`Instrument "${created.name}" already exists — using existing`);
      } else {
        success(`Instrument "${created.name}" ready`);
      }
      return created.id;
    } catch (err: any) {
      error(err.message || 'Failed to create instrument');
      return null;
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!investmentAccountId) {
      error('Please select an investment account');
      return;
    }

    let targetInstrumentId = instrumentId;
    if (isCreatingNewInstrument) {
      const newId = await handleCreateInstrumentInline();
      if (!newId) return;
      targetInstrumentId = newId;
    }

    if (!targetInstrumentId && txType !== 'FEE') {
      error('Please select an instrument');
      return;
    }

    setIsSubmitting(true);
    try {
      // Send raw user input values as decimal strings to backend
      // Backend is the authoritative source of truth for grossAmount and netAmount calculations
      const payload: any = {
        investmentAccountId,
        instrumentId: targetInstrumentId || null,
        sourceAccountId: bankAccountId || null,
        transactionType: txType,
        transactionDate: new Date(transactionDate).toISOString(),
        notes: notes.trim() || null,
      };

      if (['BUY', 'SELL'].includes(txType)) {
        payload.quantity = quantity.trim() || '0';
        payload.price = price.trim() || '0.00';
        payload.fees = fees.trim() || '0.00';
        payload.taxes = taxes.trim() || '0.00';
      } else {
        payload.quantity = '0';
        payload.price = amount.trim() || '0.00';
        payload.fees = fees.trim() || '0.00';
        payload.taxes = taxes.trim() || '0.00';
      }

      await api.investments.createTransaction(payload);

      success(`Investment ${txType.toLowerCase()} recorded successfully`);
      onSuccess();
      onClose();
    } catch (err: any) {
      error(err.message || 'Failed to record investment transaction');
    } finally {
      setIsSubmitting(false);
    }
  };

  const isTradeType = txType === 'BUY' || txType === 'SELL';
  const isDirectCashType = txType === 'DIVIDEND' || txType === 'INTEREST' || txType === 'FEE';

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Record Investment Transaction"
      description="Atomic trade execution and linked bank cash flow updates"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Transaction Type Segmented Control */}
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-400 mb-2">
            Transaction Type
          </label>
          <div className="grid grid-cols-5 gap-1.5 p-1 bg-slate-100 dark:bg-black/40 rounded-xl border border-slate-200 dark:border-white/[0.08]">
            {[
              { id: 'BUY', label: 'Buy', icon: ArrowDownLeft, color: 'text-emerald-600 dark:text-emerald-400' },
              { id: 'SELL', label: 'Sell', icon: ArrowUpRight, color: 'text-rose-600 dark:text-rose-400' },
              { id: 'DIVIDEND', label: 'Dividend', icon: Coins, color: 'text-cyan-600 dark:text-cyan-400' },
              { id: 'INTEREST', label: 'Interest', icon: Percent, color: 'text-amber-600 dark:text-amber-400' },
              { id: 'FEE', label: 'Fee', icon: Receipt, color: 'text-slate-600 dark:text-slate-300' },
            ].map((item) => {
              const Icon = item.icon;
              const isSelected = txType === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTxType(item.id as InvestmentTransactionType)}
                  className={`flex flex-col items-center justify-center py-2 px-1 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                    isSelected
                      ? 'bg-white text-slate-900 shadow-sm border border-slate-300 dark:bg-white/[0.12] dark:text-white dark:border-white/[0.15]'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-white/[0.04] border border-transparent'
                  }`}
                >
                  <Icon className={`w-4 h-4 mb-1 ${item.color}`} />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Investment Account Selection */}
        <Select
          id="tx-investment-account"
          label="Investment Account / Broker"
          value={investmentAccountId}
          onChange={(e) => setInvestmentAccountId(e.target.value)}
          required
          options={[
            { value: '', label: '-- Select Investment Account --' },
            ...investmentAccounts.map((acc) => ({
              value: acc.id,
              label: `${acc.name} ${acc.platform ? `(${acc.platform})` : ''}`,
            })),
          ]}
        />

        {/* Instrument Selection or Inline Creation */}
        {txType !== 'FEE' && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Investment Instrument
              </label>
              <button
                type="button"
                onClick={() => setIsCreatingNewInstrument(!isCreatingNewInstrument)}
                className="inline-flex flex-row items-center justify-center gap-1 whitespace-nowrap text-xs text-violet-600 hover:text-violet-700 dark:text-violet-400 dark:hover:text-violet-300 font-medium cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 shrink-0" />
                <span>{isCreatingNewInstrument ? 'Select Existing' : 'Add New Instrument'}</span>
              </button>
            </div>

            {isCreatingNewInstrument ? (
              <div className="p-3.5 rounded-xl bg-violet-50 dark:bg-violet-950/20 border border-violet-200 dark:border-violet-500/25 space-y-3">
                <Input
                  id="new-instrument-name"
                  label="Instrument / Company Name"
                  placeholder="e.g. Reliance Industries, Parag Parikh Flexi Cap"
                  value={newInstrumentName}
                  onChange={(e) => setNewInstrumentName(e.target.value)}
                  required
                />
                <div className="grid grid-cols-2 gap-2.5">
                  <Select
                    id="new-instrument-type"
                    label="Asset Type"
                    value={newInstrumentType}
                    onChange={(e) => setNewInstrumentType(e.target.value as InvestmentInstrumentType)}
                    options={INSTRUMENT_TYPES}
                  />
                  {['STOCK', 'ETF', 'GOLD', 'SGB', 'BOND', 'MUTUAL_FUND'].includes(newInstrumentType) ? (
                    <Input
                      id="new-instrument-symbol"
                      label={newInstrumentType === 'MUTUAL_FUND' ? 'Scheme / Ticker Code (Optional)' : 'Ticker Symbol'}
                      placeholder="e.g. RELIANCE, NIFTYBEES"
                      value={newInstrumentSymbol}
                      onChange={(e) => setNewInstrumentSymbol(e.target.value)}
                    />
                  ) : null}
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  {['STOCK', 'ETF'].includes(newInstrumentType) ? (
                    <Select
                      id="new-instrument-exchange"
                      label="Exchange"
                      value={newInstrumentExchange}
                      onChange={(e) => setNewInstrumentExchange(e.target.value)}
                      options={[
                        { value: 'NSE', label: 'NSE (National Stock Exchange)' },
                        { value: 'BSE', label: 'BSE (Bombay Stock Exchange)' },
                        { value: 'OTHER', label: 'Other Exchange' },
                      ]}
                    />
                  ) : null}
                  {['STOCK', 'ETF', 'MUTUAL_FUND', 'BOND', 'SGB'].includes(newInstrumentType) ? (
                    <Input
                      id="new-instrument-isin"
                      label="ISIN Code (Optional 12-char)"
                      placeholder="e.g. INE002A01018"
                      value={newInstrumentIsin}
                      onChange={(e) => setNewInstrumentIsin(e.target.value)}
                      maxLength={12}
                    />
                  ) : null}
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <Select
                    id="new-instrument-asset-class"
                    label="Asset Class"
                    value={newInstrumentAssetClass}
                    onChange={(e) => {
                      const ac = e.target.value;
                      setNewInstrumentAssetClass(ac);
                      if (ac === 'Equity') setNewInstrumentCategory('Large Cap');
                      else if (ac === 'Debt') setNewInstrumentCategory('Fixed Deposit / Govt Bond');
                      else if (ac === 'Gold') setNewInstrumentCategory('Physical / SGB / ETF');
                      else if (ac === 'Silver') setNewInstrumentCategory('ETF / Physical');
                      else setNewInstrumentCategory('Liquid / Cash');
                    }}
                    options={[
                      { value: 'Equity', label: 'Equity' },
                      { value: 'Debt', label: 'Debt' },
                      { value: 'Gold', label: 'Gold' },
                      { value: 'Silver', label: 'Silver' },
                      { value: 'Cash / Liquid', label: 'Cash / Liquid' },
                    ]}
                  />
                  <Input
                    id="new-instrument-category"
                    label="Category"
                    placeholder="e.g. Large Cap, Mid Cap, Corporate Bond"
                    value={newInstrumentCategory}
                    onChange={(e) => setNewInstrumentCategory(e.target.value)}
                  />
                </div>
              </div>
            ) : (
              <Select
                id="tx-instrument-select"
                value={instrumentId}
                onChange={(e) => setInstrumentId(e.target.value)}
                required
                options={[
                  { value: '', label: '-- Select Instrument --' },
                  ...instruments.map((inst) => ({
                    value: inst.id,
                    label: `${inst.name} ${inst.symbol ? `(${inst.symbol})` : ''} • ${inst.instrumentType}`,
                  })),
                ]}
              />
            )}
          </div>
        )}

        {/* Bank Account for Linked Cash Flow */}
        <Select
          id="tx-bank-account"
          label={
            txType === 'BUY' || txType === 'FEE'
              ? 'Source Bank / Cash Account (Funds Deducted)'
              : 'Destination Bank / Cash Account (Funds Credited)'
          }
          value={bankAccountId}
          onChange={(e) => setBankAccountId(e.target.value)}
          required
          options={[
            { value: '', label: '-- Select Bank Account --' },
            ...bankAccounts.map((acc) => ({
              value: acc.id,
              label: `${acc.name} • Balance: ${formatCurrency(acc.currentBalance, acc.currency)}`,
            })),
          ]}
        />

        {/* Date */}
        <Input
          id="tx-date"
          type="date"
          label="Transaction Date"
          value={transactionDate}
          onChange={(e) => setTransactionDate(e.target.value)}
          required
        />

        {/* Trade Inputs (Quantity, Price, Fees, Taxes) */}
        {isTradeType && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <Input
                id="tx-quantity"
                type="number"
                step="any"
                min="0.0001"
                label="Units / Quantity"
                placeholder="10"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                required
              />
              <Input
                id="tx-price"
                type="number"
                step="0.0001"
                min="0"
                label="Price per Unit (₹)"
                placeholder="1500.00"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                required
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <Input
                id="tx-fees"
                type="number"
                step="0.01"
                min="0"
                label="Brokerage & Fees (₹)"
                placeholder="20.00"
                value={fees}
                onChange={(e) => setFees(e.target.value)}
              />
              <Input
                id="tx-taxes"
                type="number"
                step="0.01"
                min="0"
                label="STT & Taxes (₹)"
                placeholder="5.00"
                value={taxes}
                onChange={(e) => setTaxes(e.target.value)}
              />
            </div>
          </div>
        )}

        {/* Direct Cash Amount for Dividend, Interest, Fee */}
        {isDirectCashType && (
          <Input
            id="tx-amount"
            type="number"
            step="0.01"
            min="0.01"
            label="Amount (₹)"
            placeholder="500.00"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            required
          />
        )}

        {/* Calculation Summary Card */}
        <Card variant="subtle" padding="none" radius="xl" className="p-3.5 space-y-1.5 shadow-xs">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Gross Investment Amount:</span>
            <span className="font-mono text-slate-800 dark:text-slate-200">{formatCurrency(totals.gross)}</span>
          </div>
          {isTradeType && (
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>Fees & Taxes:</span>
              <span className="font-mono text-slate-800 dark:text-slate-300">
                +{formatCurrency(parseFloat(fees || '0') + parseFloat(taxes || '0'))}
              </span>
            </div>
          )}
          <div className="pt-1.5 border-t border-slate-200 dark:border-white/[0.06] flex items-center justify-between text-sm font-semibold">
            <span className="text-slate-900 dark:text-white">Net Cash Flow:</span>
            <span
              className={`font-mono font-bold ${
                totals.cashImpact > 0
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : totals.cashImpact < 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-slate-700 dark:text-slate-200'
              }`}
            >
              {totals.cashImpact > 0 ? '+' : ''}
              {formatCurrency(totals.cashImpact)}
            </span>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 flex items-center gap-1">
            <AlertCircle className="w-3 h-3 text-violet-600 dark:text-violet-400" />
            {totals.label}: Updates bank balance automatically with zero duplicate ledger records.
          </p>
        </Card>

        {/* Notes */}
        <Input
          id="tx-notes"
          label="Notes / Order Remarks (Optional)"
          placeholder="e.g. Monthly SIP execution, Swing trade exit"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />

        {/* Action Buttons */}
        <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200 dark:border-white/[0.08]">
          <Button type="button" variant="ghost" onClick={onClose} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button
            type="submit"
            isLoading={isSubmitting}
            className="bg-violet-600 hover:bg-violet-500 text-white"
          >
            Record {txType}
          </Button>
        </div>
      </form>
    </Modal>
  );
};

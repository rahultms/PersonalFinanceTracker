import React, { useState, useEffect } from 'react';
import { Modal } from '../../../components/common/Modal.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Input } from '../../../components/common/Input.tsx';
import { Badge } from '../../../components/common/Badge.tsx';
import { Card } from '../../../components/common/Card.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { api } from '../../../services/api.ts';
import { formatDate } from '../../../utils/formatters.ts';
import {
  InstrumentIdentifierHistory,
  IdentifierChangePreview,
  InstrumentIdentifierType,
} from '../../../types/index.ts';
import {
  Tag,
  Calendar,
  History,
  ArrowRight,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  FileText,
  ShieldCheck,
} from 'lucide-react';

interface ChangeIdentifierModalProps {
  isOpen: boolean;
  onClose: () => void;
  instrumentId: string;
  instrumentName: string;
  currentSymbol?: string | null;
  currentIsin?: string | null;
  onIdentifierUpdated?: () => void;
}

export const ChangeIdentifierModal: React.FC<ChangeIdentifierModalProps> = ({
  isOpen,
  onClose,
  instrumentId,
  instrumentName,
  currentSymbol,
  currentIsin,
  onIdentifierUpdated,
}) => {
  const [identifierType, setIdentifierType] = useState<InstrumentIdentifierType>('SYMBOL');
  const [newValue, setNewValue] = useState('');
  const [effectiveDate, setEffectiveDate] = useState(new Date().toISOString().split('T')[0]);
  const [changeReason, setChangeReason] = useState('');

  // Workflow states
  const [preview, setPreview] = useState<IdentifierChangePreview | null>(null);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [historyList, setHistoryList] = useState<InstrumentIdentifierHistory[]>([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [activeTab, setActiveTab] = useState<'change' | 'history'>('change');

  const { success, error } = useToast();

  useEffect(() => {
    if (isOpen && instrumentId) {
      setNewValue('');
      setEffectiveDate(new Date().toISOString().split('T')[0]);
      setChangeReason('');
      setPreview(null);
      loadHistory();
    }
  }, [isOpen, instrumentId]);

  const loadHistory = async () => {
    setIsLoadingHistory(true);
    try {
      const data = await api.investments.getIdentifierHistory(instrumentId);
      setHistoryList(data || []);
    } catch (err: any) {
      // Non-blocking history load
    } finally {
      setIsLoadingHistory(false);
    }
  };

  const handlePreview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newValue.trim()) {
      error(`Please enter a new ${identifierType} value.`);
      return;
    }
    if (!effectiveDate.trim()) {
      error('Please select an effective date.');
      return;
    }

    setIsPreviewing(true);
    try {
      const res = await api.investments.previewChangeIdentifier(instrumentId, {
        identifierType,
        newValue: newValue.trim(),
        effectiveDate: effectiveDate.trim(),
        changeReason: changeReason.trim() || null,
      });
      setPreview(res);
      if (!res.canApply && res.warnings && res.warnings.length > 0) {
        error(res.warnings[0]);
      }
    } catch (err: any) {
      error(err.message || 'Failed to generate preview for identifier change.');
    } finally {
      setIsPreviewing(false);
    }
  };

  const handleApply = async () => {
    if (!preview || !preview.canApply) {
      error('Cannot apply change without a valid preview.');
      return;
    }

    setIsApplying(true);
    try {
      await api.investments.changeIdentifier(instrumentId, {
        identifierType,
        newValue: newValue.trim(),
        effectiveDate: effectiveDate.trim(),
        changeReason: changeReason.trim() || null,
      });

      success(`Successfully updated ${identifierType} to ${newValue.trim().toUpperCase()}!`);
      setPreview(null);
      setNewValue('');
      setChangeReason('');
      await loadHistory();
      if (onIdentifierUpdated) {
        onIdentifierUpdated();
      }
      setActiveTab('history');
    } catch (err: any) {
      error(err.message || 'Failed to apply identifier change.');
    } finally {
      setIsApplying(false);
    }
  };

  const currentVal = identifierType === 'SYMBOL' ? currentSymbol : currentIsin;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Identifier Management — ${instrumentName}`}
      maxWidth="lg"
    >
      <div className="space-y-5">
        {/* Subheader Current Identifiers */}
        <Card variant="subtle" padding="none" radius="xl" className="grid grid-cols-2 gap-3 p-3.5 text-xs">
          <div>
            <span className="text-slate-500 dark:text-slate-400 block font-medium">Current Symbol</span>
            <span className="font-mono font-bold text-slate-900 dark:text-white text-sm">{currentSymbol || 'N/A'}</span>
          </div>
          <div>
            <span className="text-slate-500 dark:text-slate-400 block font-medium">Current ISIN</span>
            <span className="font-mono font-bold text-slate-900 dark:text-white text-sm">{currentIsin || 'N/A'}</span>
          </div>
        </Card>

        {/* Tab switcher */}
        <div className="flex items-center gap-2 border-b border-slate-200 dark:border-white/[0.08] pb-2">
          <button
            type="button"
            onClick={() => setActiveTab('change')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors flex items-center gap-1.5 ${
              activeTab === 'change'
                ? 'bg-emerald-500/10 text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-400 border border-emerald-500/30'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Tag className="w-3.5 h-3.5" />
            Change Identifier
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors flex items-center gap-1.5 ${
              activeTab === 'history'
                ? 'bg-emerald-500/10 text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-400 border border-emerald-500/30'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            History ({historyList.length})
          </button>
        </div>

        {activeTab === 'change' ? (
          <div className="space-y-4">
            <form onSubmit={handlePreview} className="space-y-4">
              {/* Identifier Type Selection */}
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">Identifier Type</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setIdentifierType('SYMBOL');
                      setPreview(null);
                    }}
                    className={`py-2 px-3 text-xs font-semibold rounded-lg border text-center transition-all ${
                      identifierType === 'SYMBOL'
                        ? 'border-emerald-500 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                        : 'border-slate-200 dark:border-white/[0.08] bg-slate-100 dark:bg-black/20 text-slate-700 dark:text-slate-400 hover:bg-slate-200 dark:hover:text-white'
                    }`}
                  >
                    Trading Symbol
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIdentifierType('ISIN');
                      setPreview(null);
                    }}
                    className={`py-2 px-3 text-xs font-semibold rounded-lg border text-center transition-all ${
                      identifierType === 'ISIN'
                        ? 'border-emerald-500 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                        : 'border-slate-200 dark:border-white/[0.08] bg-slate-100 dark:bg-black/20 text-slate-700 dark:text-slate-400 hover:bg-slate-200 dark:hover:text-white'
                    }`}
                  >
                    ISIN
                  </button>
                </div>
              </div>

              {/* New Identifier Value */}
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  New {identifierType === 'SYMBOL' ? 'Symbol' : 'ISIN'} Value
                </label>
                <Input
                  type="text"
                  value={newValue}
                  onChange={(e) => {
                    setNewValue(e.target.value.toUpperCase());
                    setPreview(null);
                  }}
                  placeholder={
                    identifierType === 'SYMBOL' ? 'e.g. RELIANCE, TCS' : 'e.g. INE002A01018 (12 characters)'
                  }
                  required
                />
                <span className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 block">
                  Current active value: <strong className="font-mono text-slate-700 dark:text-slate-300">{currentVal || 'None'}</strong>
                </span>
              </div>

              {/* Effective Date */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-medium text-slate-700 dark:text-slate-300">Effective Date (Inclusive)</label>
                  <button
                    type="button"
                    onClick={() => {
                      setEffectiveDate(new Date().toISOString().split('T')[0]);
                      setPreview(null);
                    }}
                    className="text-[11px] text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                  >
                    Set to Today
                  </button>
                </div>
                <Input
                  type="date"
                  value={effectiveDate}
                  onChange={(e) => {
                    setEffectiveDate(e.target.value);
                    setPreview(null);
                  }}
                  required
                />
                <span className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 block">
                  Starting from this date, transactions and reports will use the new identifier.
                </span>
              </div>

              {/* Change Reason */}
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Change Reason / Regulatory Source (Optional)
                </label>
                <Input
                  type="text"
                  value={changeReason}
                  onChange={(e) => setChangeReason(e.target.value)}
                  placeholder="e.g. Corporate rebranding, Exchange re-ticker, ISIN reclassification"
                />
              </div>

              {/* Preview Button */}
              <div className="flex justify-end pt-1">
                <Button
                  type="submit"
                  variant="secondary"
                  disabled={isPreviewing || !newValue.trim()}
                  leftIcon={isPreviewing ? <Loader2 className="w-4 h-4 animate-spin" /> : undefined}
                >
                  {isPreviewing ? 'Validating & Previewing...' : 'Preview Impact'}
                </Button>
              </div>
            </form>

            {/* Preview Card */}
            {preview && (
              <Card variant="subtle" padding="sm" radius="xl" className="space-y-3.5 transition-all shadow-sm">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    <span className="text-xs font-semibold text-slate-900 dark:text-white">Impact Analysis Preview</span>
                  </div>
                  <Badge variant={preview.canApply ? 'success' : 'danger'}>
                    {preview.canApply ? 'Ready to Apply' : 'Conflicts Detected'}
                  </Badge>
                </div>

                <div className="flex items-center justify-center gap-3 py-2 bg-white dark:bg-[#07080D]/75 border border-slate-200/80 dark:border-white/[0.06] rounded-lg text-xs font-mono">
                  <span className="text-slate-500 dark:text-slate-400">{preview.currentValue || '(None)'}</span>
                  <ArrowRight className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  <span className="text-emerald-600 dark:text-emerald-300 font-bold">{preview.proposedValue}</span>
                  <span className="text-slate-500 dark:text-slate-400 text-[10px]">as of {preview.effectiveDate}</span>
                </div>

                {preview.warnings && preview.warnings.length > 0 && (
                  <div className="p-3 bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/20 rounded-lg space-y-1">
                    {preview.warnings.map((w, idx) => (
                      <div key={idx} className="flex items-start gap-2 text-xs text-rose-700 dark:text-rose-300">
                        <AlertTriangle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                        <span>{w}</span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-3 gap-2 text-center text-xs pt-1">
                  <div className="p-2 bg-white dark:bg-[#07080D]/75 border border-slate-200/80 dark:border-white/[0.06] rounded-lg shadow-xs">
                    <span className="text-[10px] text-slate-500 dark:text-slate-400 block uppercase">Holdings Affected</span>
                    <span className="font-mono text-slate-900 dark:text-white font-semibold">{preview.impact.holdingQuantity} units</span>
                  </div>
                  <div className="p-2 bg-white dark:bg-[#07080D]/75 border border-slate-200/80 dark:border-white/[0.06] rounded-lg shadow-xs">
                    <span className="text-[10px] text-slate-500 dark:text-slate-400 block uppercase">Historical Trades</span>
                    <span className="font-mono text-slate-900 dark:text-white font-semibold">{preview.impact.transactionCount} records</span>
                  </div>
                  <div className="p-2 bg-white dark:bg-[#07080D]/75 border border-slate-200/80 dark:border-white/[0.06] rounded-lg shadow-xs">
                    <span className="text-[10px] text-slate-500 dark:text-slate-400 block uppercase">FIFO Tax Lots</span>
                    <span className="font-mono text-slate-900 dark:text-white font-semibold">{preview.impact.openFifoLotsCount} lots</span>
                  </div>
                </div>

                <div className="p-2.5 bg-emerald-50 dark:bg-emerald-500/5 border border-emerald-200 dark:border-emerald-500/20 rounded-lg text-[11px] text-emerald-800 dark:text-emerald-300/90 leading-relaxed">
                  ✓ <strong>Accounting & Tax Invariance:</strong> This is a metadata event. Internal instrument ID remains identical. Holdings, average costs, FIFO tax lots, and corporate actions will NOT be mutated or re-traded.
                </div>

                <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-white/[0.08]">
                  <Button variant="ghost" onClick={() => setPreview(null)} disabled={isApplying}>
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    onClick={handleApply}
                    disabled={!preview.canApply || isApplying}
                    leftIcon={isApplying ? <Loader2 className="w-4 h-4 animate-spin" /> : undefined}
                  >
                    {isApplying ? 'Applying Atomically...' : 'Confirm & Apply Change'}
                  </Button>
                </div>
              </Card>
            )}
          </div>
        ) : (
          /* History View */
          <div className="space-y-3">
            {isLoadingHistory ? (
              <div className="py-8 text-center text-slate-400 text-xs">
                <Loader2 className="w-5 h-5 mx-auto animate-spin mb-2" />
                Loading identifier history...
              </div>
            ) : historyList.length === 0 ? (
              <div className="py-8 text-center text-slate-500 dark:text-slate-400 text-xs">
                No previous identifier changes recorded for this instrument.
              </div>
            ) : (
              <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
                {historyList.map((item) => (
                  <Card
                    key={item.id}
                    variant="subtle"
                    padding="none"
                    radius="xl"
                    className="p-3 text-xs space-y-1.5 shadow-xs"
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-white">
                        <Badge variant="slate">{item.identifierType}</Badge>
                        <span className="font-mono text-slate-600 dark:text-slate-300">{item.oldValue || '(None)'}</span>
                        <ArrowRight className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span className="font-mono text-emerald-600 dark:text-emerald-400 font-bold">{item.newValue}</span>
                      </div>
                      <Badge variant={item.effectiveTo ? 'slate' : 'emerald'}>
                        {item.effectiveTo ? 'Closed' : 'Active'}
                      </Badge>
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 pt-1 border-t border-slate-200 dark:border-white/[0.04]">
                      <span>
                        Effective:{' '}
                        <strong className="text-slate-700 dark:text-slate-300">
                          {formatDate(item.effectiveFrom)}
                        </strong>{' '}
                        →{' '}
                        <strong className="text-slate-700 dark:text-slate-300">
                          {item.effectiveTo ? formatDate(item.effectiveTo) : 'Present'}
                        </strong>
                      </span>
                      {item.changeReason && (
                        <span className="italic text-slate-500 dark:text-slate-400 truncate max-w-[200px]" title={item.changeReason}>
                          "{item.changeReason}"
                        </span>
                      )}
                    </div>
                  </Card>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
};

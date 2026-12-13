import React, { useState, useEffect } from 'react';
import { InvestmentHolding, InvestmentTransaction } from '../../../types/index.ts';
import { Modal } from '../../../components/common/Modal.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Input } from '../../../components/common/Input.tsx';
import { Badge } from '../../../components/common/Badge.tsx';
import { Card } from '../../../components/common/Card.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { api } from '../../../services/api.ts';
import { formatCurrency, formatDate, formatUnitPrice, formatUnitPriceInput } from '../../../utils/formatters.ts';
import {
  TrendingUp,
  TrendingDown,
  Edit2,
  Check,
  X,
  Clock,
  RefreshCw,
  Tag,
} from 'lucide-react';
import { ChangeIdentifierModal } from './ChangeIdentifierModal.tsx';
import {
  getInvestmentTransactionTypeMeta,
  formatInvestmentTransactionDisplay,
} from '../utils/investmentTransactionTypes.ts';

export const HoldingTransactionHistoryRow: React.FC<{
  tx: InvestmentTransaction;
  currency?: string;
}> = ({ tx, currency = 'INR' }) => {
  const typeMeta = getInvestmentTransactionTypeMeta(tx.transactionType);
  const valueDisplay = formatInvestmentTransactionDisplay(tx, currency);
  const totalFees = parseFloat(tx.fees || '0') + parseFloat(tx.taxes || '0');

  return (
    <div className="p-3 rounded-xl bg-white dark:bg-white/[0.02] hover:bg-slate-50 dark:hover:bg-white/[0.04] border border-slate-200 dark:border-white/[0.06] flex items-center justify-between text-xs transition-colors shadow-sm">
      <div className="flex items-center gap-3">
        <Badge variant={typeMeta.badgeVariant}>{typeMeta.label}</Badge>
        <div>
          <div className="font-medium text-slate-800 dark:text-slate-200">
            {valueDisplay.secondaryText || valueDisplay.primaryText}
          </div>
          <div className="text-[10px] text-slate-500 dark:text-slate-400 flex items-center gap-2">
            <span>{formatDate(tx.transactionDate)}</span>
            {tx.transactionType === 'SELL' && tx.realizedPnl !== null && tx.realizedPnl !== undefined && (
              <span
                className={`font-mono font-medium ${
                  parseFloat(tx.realizedPnl) >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                P&L: {parseFloat(tx.realizedPnl) > 0 ? '+' : ''}
                {formatCurrency(tx.realizedPnl, currency)}
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="text-right">
        <div
          className={`font-mono font-semibold ${
            valueDisplay.isUnitDisplay
              ? 'text-violet-700 dark:text-violet-300'
              : 'text-slate-900 dark:text-slate-100'
          }`}
        >
          {valueDisplay.primaryText}
        </div>
        {totalFees > 0 && (
          <div className="text-[10px] text-slate-500 dark:text-slate-400">
            Fees: {formatCurrency(totalFees, currency)}
          </div>
        )}
      </div>
    </div>
  );
};

interface HoldingDetailsModalProps {
  isOpen: boolean;
  onClose: () => void;
  holding: InvestmentHolding | null;
  onValuationUpdated?: () => void;
}

export const HoldingDetailsModal: React.FC<HoldingDetailsModalProps> = ({
  isOpen,
  onClose,
  holding,
  onValuationUpdated,
}) => {
  const [transactions, setTransactions] = useState<InvestmentTransaction[]>([]);
  const [totalTxCount, setTotalTxCount] = useState(0);
  const [isLoadingTx, setIsLoadingTx] = useState(false);

  // Price Edit Mode
  const [isEditingPrice, setIsEditingPrice] = useState(false);
  const [newPrice, setNewPrice] = useState('');
  const [isSavingPrice, setIsSavingPrice] = useState(false);
  const [isRefreshingPrice, setIsRefreshingPrice] = useState(false);
  const [isIdentifierModalOpen, setIsIdentifierModalOpen] = useState(false);

  const { success, error, info } = useToast();

  useEffect(() => {
    if (holding && isOpen) {
      setNewPrice(formatUnitPriceInput(holding.currentPrice || '0.00'));
      setIsEditingPrice(false);
      loadTransactionHistory();
    }
  }, [holding, isOpen]);

  const loadTransactionHistory = async () => {
    if (!holding) return;
    setIsLoadingTx(true);
    try {
      const res = await api.investments.getTransactions({
        investmentAccountId: holding.investmentAccountId,
        instrumentId: holding.instrumentId,
      });
      setTransactions(res.items || []);
      setTotalTxCount(res.total ?? (res.items || []).length);
    } catch (err: any) {
      error('Failed to load transaction history');
    } finally {
      setIsLoadingTx(false);
    }
  };

  const handleRefreshFromMarket = async () => {
    if (!holding) return;
    setIsRefreshingPrice(true);
    try {
      const res = await api.investments.refreshInstrumentPrice(holding.instrumentId);
      if (res.updated) {
        success(`Price updated to ${formatUnitPrice(res.latestPrice?.price || '0', holding.currency)} via ${res.source || 'market'}`);
        if (onValuationUpdated) {
          onValuationUpdated();
        }
      } else {
        info(res.message || 'Market price unchanged or feed unavailable.');
      }
    } catch (err: any) {
      error(err.message || 'Failed to fetch latest market price');
    } finally {
      setIsRefreshingPrice(false);
    }
  };

  const handleUpdatePrice = async () => {
    if (!holding) return;
    const trimmed = newPrice.trim();
    const p = Number(trimmed);
    if (!trimmed || !Number.isFinite(p) || p <= 0) {
      error('Please enter a valid price greater than zero');
      return;
    }

    setIsSavingPrice(true);
    try {
      await api.investments.recordPrice(holding.instrumentId, {
        price: trimmed,
        currency: holding.currency,
        source: 'MANUAL',
      });
      success('Holding price & valuation updated');
      setIsEditingPrice(false);
      if (onValuationUpdated) {
        onValuationUpdated();
      }
    } catch (err: any) {
      error(err.message || 'Failed to update holding valuation');
    } finally {
      setIsSavingPrice(false);
    }
  };

  if (!holding) return null;

  const invested = parseFloat(holding.investedAmount || '0');
  const currentVal = parseFloat(holding.currentValue || '0');
  const unrealizedPnl = parseFloat(holding.unrealizedPnl || holding.unrealizedGainLoss || String(currentVal - invested));
  const rawReturnPct = holding.unrealizedReturnPercentage ?? holding.unrealizedGainLossPercentage ?? (invested > 0 ? (unrealizedPnl / invested) * 100 : 0);
  const returnPct = typeof rawReturnPct === 'number' ? rawReturnPct : (Number(rawReturnPct) || 0);
  const realizedPnl = parseFloat(holding.realizedPnl || '0');
  const totalDividendIncome = parseFloat(holding.totalDividendIncome || '0');
  const totalPnl = parseFloat(holding.totalPnl || String(unrealizedPnl + realizedPnl));
  const isProfit = unrealizedPnl >= 0;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={holding.instrumentName || 'Holding Position'}
      description={`${holding.symbol || holding.instrumentType} • ${holding.accountName || 'Account'}`}
    >
      <div className="space-y-5">
        {/* Instrument Identifier History & Management */}
        <Card variant="subtle" padding="none" radius="xl" className="flex items-center justify-between p-3 text-xs">
          <div className="flex items-center gap-4">
            <div>
              <span className="text-[10px] text-slate-500 dark:text-slate-400 block font-semibold uppercase">Symbol</span>
              <span className="font-mono font-bold text-slate-900 dark:text-white text-sm">{holding.symbol || 'N/A'}</span>
            </div>
            {holding.isin && (
              <div className="border-l border-slate-200 dark:border-white/[0.08] pl-4">
                <span className="text-[10px] text-slate-500 dark:text-slate-400 block font-semibold uppercase">ISIN</span>
                <span className="font-mono text-slate-700 dark:text-slate-300 text-xs">{holding.isin}</span>
              </div>
            )}
          </div>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setIsIdentifierModalOpen(true)}
            leftIcon={<Tag className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />}
            className="text-xs h-7"
          >
            Symbol / ISIN History
          </Button>
        </Card>

        {/* Top Valuation Metrics Card */}
        <Card variant="subtle" padding="sm" radius="2xl" className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Current Position Value
              </span>
              <div className="text-2xl font-bold font-mono text-slate-900 dark:text-white tracking-tight mt-0.5">
                {formatCurrency(holding.currentValue, holding.currency)}
              </div>
            </div>
            <div className={`text-right ${isProfit ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
              <div className="flex items-center justify-end gap-1 text-sm font-semibold font-mono">
                {isProfit ? <TrendingUp className="w-4 h-4" /> : <TrendingDown className="w-4 h-4" />}
                {isProfit ? '+' : ''}
                {formatCurrency(unrealizedPnl, holding.currency)}
              </div>
              <span className="text-xs font-mono">
                {isProfit ? '+' : ''}
                {returnPct.toFixed(2)}% Unrealized
              </span>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2.5 pt-3 border-t border-slate-200 dark:border-white/[0.06] text-xs">
            <div>
              <span className="text-slate-500 dark:text-slate-400 block text-[10px] uppercase font-semibold">Quantity / Units</span>
              <span className="font-mono text-slate-800 dark:text-slate-200 font-medium text-sm">{holding.quantity}</span>
            </div>
            <div>
              <span className="text-slate-500 dark:text-slate-400 block text-[10px] uppercase font-semibold">Average Cost</span>
              <span className="font-mono text-slate-800 dark:text-slate-200 font-medium text-sm">
                {formatUnitPrice(holding.averageCost, holding.currency)}
              </span>
            </div>
            <div>
              <span className="text-slate-500 dark:text-slate-400 block text-[10px] uppercase font-semibold">Total Invested</span>
              <span className="font-mono text-slate-800 dark:text-slate-200 font-medium text-sm">
                {formatCurrency(holding.investedAmount, holding.currency)}
              </span>
            </div>
          </div>

          {(realizedPnl !== 0 || totalDividendIncome > 0) && (
            <div className="grid grid-cols-2 gap-2.5 pt-3 border-t border-slate-200 dark:border-white/[0.06] text-xs">
              <div>
                <span className="text-slate-500 dark:text-slate-400 block text-[10px] uppercase font-semibold">Realized P&L</span>
                <span className={`font-mono font-medium text-sm ${realizedPnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                  {realizedPnl > 0 ? '+' : ''}{formatCurrency(realizedPnl, holding.currency)}
                </span>
              </div>
              <div>
                <span className="text-slate-500 dark:text-slate-400 block text-[10px] uppercase font-semibold">Total P&L</span>
                <span className={`font-mono font-medium text-sm ${totalPnl >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                  {totalPnl > 0 ? '+' : ''}{formatCurrency(totalPnl, holding.currency)}
                </span>
              </div>
            </div>
          )}

          {/* Quick Price Update Section */}
          <div className="pt-3 border-t border-slate-200 dark:border-white/[0.06] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <span className="text-slate-500 dark:text-slate-400">Current Market Price:</span>
              {isEditingPrice ? (
                <div className="flex items-center gap-1.5">
                  <Input
                    id="edit-current-price"
                    type="number"
                    step="any"
                    min="0.0001"
                    value={newPrice}
                    onChange={(e) => setNewPrice(e.target.value)}
                    className="w-24 py-1 text-xs"
                  />
                  <button
                    type="button"
                    onClick={handleUpdatePrice}
                    disabled={isSavingPrice}
                    className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/30 transition-colors cursor-pointer"
                    title="Save price"
                    aria-label="Save market price"
                  >
                    <Check className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsEditingPrice(false)}
                    className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-slate-200 dark:bg-white/[0.06] text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
                    title="Cancel"
                    aria-label="Cancel editing market price"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <span className="font-mono font-semibold text-slate-900 dark:text-white">
                    {parseFloat(holding.currentPrice || '0') > 0 ? (
                      formatUnitPrice(holding.currentPrice, holding.currency)
                    ) : (
                      <span className="text-slate-400 dark:text-slate-500 italic text-xs font-normal">Price unavailable</span>
                    )}
                  </span>
                  {holding.priceSource && (
                    <span className={`text-[9px] px-1.5 py-0.5 rounded font-sans uppercase font-medium ${
                      holding.priceSource === 'AMFI'
                        ? 'text-violet-600 dark:text-violet-400 bg-violet-50 dark:bg-violet-950/40 border border-violet-200 dark:border-violet-500/20'
                        : holding.priceSource === 'YAHOO_FINANCE' || holding.priceSource === 'FREE_STOCK_PROVIDER'
                        ? 'text-cyan-600 dark:text-cyan-400 bg-cyan-50 dark:bg-cyan-950/40 border border-cyan-200 dark:border-cyan-500/20'
                        : 'text-slate-600 dark:text-slate-400 bg-slate-100 dark:bg-white/[0.04] border border-slate-200 dark:border-white/[0.06]'
                    }`}>
                      {holding.priceSource === 'YAHOO_FINANCE' ? 'Yahoo Finance' : holding.priceSource === 'FREE_STOCK_PROVIDER' ? 'Free Feed' : holding.priceSource}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => setIsEditingPrice(true)}
                    className="inline-flex items-center justify-center w-7 h-7 text-violet-600 hover:text-violet-700 dark:text-violet-400 dark:hover:text-violet-300 rounded-md hover:bg-slate-100 dark:hover:bg-white/[0.04] transition-colors cursor-pointer"
                    title="Manual Price Edit"
                    aria-label="Edit market price manually"
                  >
                    <Edit2 className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={handleRefreshFromMarket}
                    disabled={isRefreshingPrice}
                    className="inline-flex flex-row items-center justify-center gap-1 whitespace-nowrap text-cyan-600 hover:text-cyan-700 dark:text-cyan-400 dark:hover:text-cyan-300 px-1.5 py-1 rounded-md hover:bg-slate-100 dark:hover:bg-white/[0.04] transition-colors cursor-pointer text-[11px]"
                    title="Refresh daily price from AMFI or Yahoo Finance"
                    aria-label="Refresh daily price from market"
                  >
                    <RefreshCw className={`w-3 h-3 shrink-0 ${isRefreshingPrice ? 'animate-spin' : ''}`} />
                    <span className="hidden sm:inline">Refresh Daily Price</span>
                  </button>
                </div>
              )}
            </div>
            <span className="text-[10px] text-slate-500 dark:text-slate-400">Account: {holding.accountName}</span>
          </div>
        </Card>

        {/* Transaction History Sub-Section */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />
              Transaction History ({totalTxCount})
            </h4>
          </div>

          {isLoadingTx ? (
            <div className="py-6 text-center text-xs text-slate-400">Loading historical trades...</div>
          ) : transactions.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-400 border border-dashed border-slate-200 dark:border-white/[0.06] rounded-xl">
              No transactions recorded for this holding.
            </div>
          ) : (
            <div className="max-h-60 overflow-y-auto space-y-2 pr-1">
              {transactions.map((tx) => (
                <HoldingTransactionHistoryRow
                  key={tx.id}
                  tx={tx}
                  currency={holding.currency}
                />
              ))}
            </div>
          )}
        </div>

        {/* Modal Close Button */}
        <div className="flex justify-end pt-2 border-t border-slate-200 dark:border-white/[0.08]">
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>

      {/* Symbol / ISIN Identifier Management Modal */}
      <ChangeIdentifierModal
        isOpen={isIdentifierModalOpen}
        onClose={() => setIsIdentifierModalOpen(false)}
        instrumentId={holding.instrumentId}
        instrumentName={holding.instrumentName || holding.symbol || 'Instrument'}
        currentSymbol={holding.symbol}
        currentIsin={holding.isin}
        onIdentifierUpdated={() => {
          if (onValuationUpdated) {
            onValuationUpdated();
          }
        }}
      />
    </Modal>
  );
};

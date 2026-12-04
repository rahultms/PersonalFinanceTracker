import React, { useState, useEffect, useMemo } from 'react';
import { InvestmentTransaction, InvestmentAccount } from '../../../types/index.ts';
import { Button } from '../../../components/common/Button.tsx';
import { Badge } from '../../../components/common/Badge.tsx';
import { Card } from '../../../components/common/Card.tsx';
import { EmptyState } from '../../../components/common/EmptyState.tsx';
import { ConfirmationModal } from '../../../components/common/ConfirmationModal.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { api } from '../../../services/api.ts';
import { formatCurrency, formatDate } from '../../../utils/formatters.ts';
import { InvestmentTransactionModal } from '../components/InvestmentTransactionModal.tsx';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Coins,
  Percent,
  Receipt,
  Plus,
  Search,
  Filter,
  Loader2,
  AlertCircle,
  RefreshCw,
  Clock,
  RotateCcw,
} from 'lucide-react';

interface InvestmentTransactionsViewProps {
  onTransactionReversed?: () => void;
}

export const InvestmentTransactionsView: React.FC<InvestmentTransactionsViewProps> = ({
  onTransactionReversed,
}) => {
  const [transactions, setTransactions] = useState<InvestmentTransaction[]>([]);
  const [accounts, setAccounts] = useState<InvestmentAccount[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Filters & Search
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedType, setSelectedType] = useState<string>('ALL');
  const [selectedAccountId, setSelectedAccountId] = useState<string>('ALL');

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);

  // Delete & Reverse Confirmation State
  const [txToReverse, setTxToReverse] = useState<InvestmentTransaction | null>(null);
  const [isReversing, setIsReversing] = useState(false);

  const { success, error: toastError } = useToast();

  const loadData = async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const [txRes, accs] = await Promise.all([
        api.investments.getTransactions({ limit: 100 }),
        api.investments.getAccounts(false),
      ]);
      setTransactions(txRes.items || []);
      setTotalCount(txRes.total || 0);
      setAccounts(accs || []);
    } catch (err: any) {
      const msg = err.message || 'Failed to load investment transactions';
      setErrorMsg(msg);
      toastError(msg);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleConfirmReverse = async () => {
    if (!txToReverse || isReversing) return;
    setIsReversing(true);
    try {
      await api.investments.deleteTransaction(txToReverse.id);
      success('Investment transaction deleted and effects reversed successfully.');
      setTxToReverse(null);
      await loadData();
      if (onTransactionReversed) {
        onTransactionReversed();
      }
    } catch (err: any) {
      toastError(err.message || 'Failed to reverse investment transaction');
    } finally {
      setIsReversing(false);
    }
  };

  const isReversalSupported = (type: string) => {
    return ['BUY', 'SELL', 'DIVIDEND', 'INTEREST', 'FEE', 'BONUS', 'SPLIT'].includes(type);
  };

  const filteredTransactions = useMemo(() => {
    return transactions.filter((tx) => {
      // Search
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchName = tx.instrumentName ? tx.instrumentName.toLowerCase().includes(q) : false;
        const matchSymbol = tx.symbol ? tx.symbol.toLowerCase().includes(q) : false;
        const matchNotes = tx.notes ? tx.notes.toLowerCase().includes(q) : false;
        if (!matchName && !matchSymbol && !matchNotes) return false;
      }

      // Type Filter
      if (selectedType !== 'ALL' && tx.transactionType !== selectedType) {
        return false;
      }

      // Account Filter
      if (selectedAccountId !== 'ALL' && tx.investmentAccountId !== selectedAccountId) {
        return false;
      }

      return true;
    });
  }, [transactions, searchQuery, selectedType, selectedAccountId]);

  const getTxTypeBadge = (type: string) => {
    switch (type) {
      case 'BUY':
        return (
          <Badge variant="emerald" size="sm">
            <ArrowDownLeft className="w-3 h-3" /> BUY
          </Badge>
        );
      case 'SELL':
        return (
          <Badge variant="rose" size="sm">
            <ArrowUpRight className="w-3 h-3" /> SELL
          </Badge>
        );
      case 'DIVIDEND':
        return (
          <Badge variant="cyan" size="sm">
            <Coins className="w-3 h-3" /> DIVIDEND
          </Badge>
        );
      case 'INTEREST':
        return (
          <Badge variant="amber" size="sm">
            <Percent className="w-3 h-3" /> INTEREST
          </Badge>
        );
      case 'FEE':
        return (
          <Badge variant="slate" size="sm">
            <Receipt className="w-3 h-3" /> FEE
          </Badge>
        );
      default:
        return <Badge variant="slate" size="sm">{type}</Badge>;
    }
  };

  if (isLoading) {
    return (
      <div className="py-20 flex flex-col items-center justify-center text-slate-400">
        <Loader2 className="w-8 h-8 animate-spin text-violet-500 mb-3" />
        <p className="text-sm font-medium">Loading investment trade ledger...</p>
      </div>
    );
  }

  if (errorMsg && transactions.length === 0) {
    return (
      <Card variant="error" padding="lg" radius="2xl" className="p-8 text-center space-y-4 max-w-xl mx-auto my-8">
        <AlertCircle className="w-10 h-10 text-rose-500 dark:text-rose-400 mx-auto" />
        <h3 className="text-base font-semibold text-slate-900 dark:text-white">Error loading transactions</h3>
        <p className="text-xs text-rose-700 dark:text-rose-300">{errorMsg}</p>
        <Button
          onClick={loadData}
          variant="outline"
          size="sm"
          leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
        >
          Try Again
        </Button>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">Investment Transactions</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Complete audit trail of buy/sell orders, dividend payouts, interests, and platform fees
          </p>
        </div>

        <Button
          onClick={() => setIsModalOpen(true)}
          leftIcon={<Plus className="w-4 h-4" />}
          className="bg-violet-600 hover:bg-violet-500 text-white shadow-lg shadow-violet-600/20"
        >
          Record Transaction
        </Button>
      </div>

      {transactions.length === 0 ? (
        <EmptyState
          icon={<Clock className="w-7 h-7 text-violet-500 dark:text-violet-400" />}
          title="No investment transactions yet"
          description="Record your buy orders, sell proceeds, or dividend distributions to maintain a verifiable ledger."
          actionLabel="Record Transaction"
          onAction={() => setIsModalOpen(true)}
        />
      ) : (
        <>
          {/* Filters Bar */}
          <Card variant="default" padding="sm" radius="2xl" className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                placeholder="Search instrument, symbol, or notes..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-3 py-1.5 bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-white/[0.08] rounded-xl text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-violet-500/50"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Type Filter */}
              <select
                value={selectedType}
                onChange={(e) => setSelectedType(e.target.value)}
                className="px-3 py-1.5 bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-white/[0.08] rounded-xl text-xs text-slate-800 dark:text-slate-200 focus:outline-none focus:border-violet-500/50 cursor-pointer"
              >
                <option value="ALL">All Transaction Types</option>
                <option value="BUY">BUY</option>
                <option value="SELL">SELL</option>
                <option value="DIVIDEND">DIVIDEND</option>
                <option value="INTEREST">INTEREST</option>
                <option value="FEE">FEE</option>
              </select>

              {/* Account Filter */}
              <select
                value={selectedAccountId}
                onChange={(e) => setSelectedAccountId(e.target.value)}
                className="px-3 py-1.5 bg-slate-50 dark:bg-black/40 border border-slate-200 dark:border-white/[0.08] rounded-xl text-xs text-slate-800 dark:text-slate-200 focus:outline-none focus:border-violet-500/50 cursor-pointer"
              >
                <option value="ALL">All Accounts</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
          </Card>

          {/* Transactions Table */}
          {filteredTransactions.length === 0 ? (
            <Card variant="default" padding="none" radius="2xl" className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              No transactions match your search & filter criteria.
            </Card>
          ) : (
            <Card variant="default" padding="none" radius="2xl" className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200/90 dark:border-white/[0.08] bg-slate-50 dark:bg-black/30 text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                      <th className="py-3 px-4">Date</th>
                      <th className="py-3 px-3">Type</th>
                      <th className="py-3 px-3">Instrument</th>
                      <th className="py-3 px-3">Account</th>
                      <th className="py-3 px-3 text-right">Units / Price</th>
                      <th className="py-3 px-3 text-right">Fees & Taxes</th>
                      <th className="py-3 px-4 text-right">Net Settlement</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-white/[0.04] text-xs">
                    {filteredTransactions.map((tx) => {
                      const totalFees = parseFloat(tx.fees || '0') + parseFloat(tx.taxes || '0');
                      const hasUnits = tx.quantity && parseFloat(tx.quantity) > 0;
                      const canReverse = isReversalSupported(tx.transactionType);

                      return (
                        <tr key={tx.id} className="hover:bg-slate-50 dark:hover:bg-white/[0.02] transition-colors">
                          {/* Date */}
                          <td className="py-3.5 px-4 font-mono text-slate-700 dark:text-slate-300 whitespace-nowrap">
                            {formatDate(tx.transactionDate)}
                          </td>

                          {/* Type */}
                          <td className="py-3.5 px-3 whitespace-nowrap">
                            {getTxTypeBadge(tx.transactionType)}
                          </td>

                          {/* Instrument */}
                          <td className="py-3.5 px-3">
                            <div className="font-medium text-slate-900 dark:text-white">
                              {tx.instrumentName || 'General Account Fee'}
                            </div>
                            {tx.notes && (
                              <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate max-w-xs mt-0.5">
                                {tx.notes}
                              </div>
                            )}
                          </td>

                          {/* Account */}
                          <td className="py-3.5 px-3 text-slate-700 dark:text-slate-300 font-medium whitespace-nowrap">
                            {tx.accountName}
                          </td>

                          {/* Units / Price */}
                          <td className="py-3.5 px-3 text-right font-mono text-slate-700 dark:text-slate-300 whitespace-nowrap">
                            {hasUnits ? (
                              <>
                                <span className="font-semibold text-slate-900 dark:text-white">{tx.quantity}</span> @{' '}
                                {formatCurrency(tx.price)}
                              </>
                            ) : (
                              '—'
                            )}
                          </td>

                          {/* Fees & Taxes */}
                          <td className="py-3.5 px-3 text-right font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            {totalFees > 0 ? formatCurrency(totalFees) : '₹0.00'}
                          </td>

                          {/* Net Settlement */}
                          <td className="py-3.5 px-4 text-right whitespace-nowrap">
                            <span
                              className={`font-mono font-bold block ${
                                tx.transactionType === 'SELL' ||
                                tx.transactionType === 'DIVIDEND' ||
                                tx.transactionType === 'INTEREST'
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {formatCurrency(tx.netAmount)}
                            </span>
                            {tx.transactionType === 'SELL' && tx.realizedPnl !== null && tx.realizedPnl !== undefined && (
                              <span
                                className={`text-[10px] font-mono font-medium block mt-0.5 ${
                                  parseFloat(tx.realizedPnl) >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                                }`}
                              >
                                P&L: {parseFloat(tx.realizedPnl) > 0 ? '+' : ''}
                                {formatCurrency(tx.realizedPnl)}
                              </span>
                            )}
                          </td>

                          {/* Actions */}
                          <td className="py-3.5 px-4 text-right whitespace-nowrap">
                            {canReverse ? (
                              <button
                                type="button"
                                onClick={() => setTxToReverse(tx)}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-500/10 hover:bg-rose-100 dark:hover:bg-rose-500/20 border border-rose-200 dark:border-rose-500/20 transition-all cursor-pointer"
                                title="Delete this transaction and reverse its cash & holding effects"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>Delete & Reverse</span>
                              </button>
                            ) : (
                              <span className="text-[10px] text-slate-400 dark:text-slate-500 italic">
                                Non-reversible
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      )}

      {/* Transaction Modal */}
      <InvestmentTransactionModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSuccess={loadData}
      />

      {/* Delete & Reverse Confirmation Modal */}
      <ConfirmationModal
        isOpen={Boolean(txToReverse)}
        onClose={() => !isReversing && setTxToReverse(null)}
        onConfirm={handleConfirmReverse}
        title="Delete & Reverse Transaction?"
        message="This investment transaction affects your holdings and cash balance. Deleting it will reverse those effects."
        actionType="DELETE_AND_REVERSE"
        confirmLabel="Delete & Reverse"
        cancelLabel="Cancel"
        isLoading={isReversing}
      />
    </div>
  );
};

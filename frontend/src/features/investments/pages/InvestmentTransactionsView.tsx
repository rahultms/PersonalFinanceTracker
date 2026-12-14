import React, { useState, useEffect, useReducer, useRef, useCallback } from 'react';
import {
  InvestmentTransaction,
  InvestmentAccount,
  InvestmentInstrument,
} from '../../../types/index.ts';
import { Button } from '../../../components/common/Button.tsx';
import { Badge } from '../../../components/common/Badge.tsx';
import { Card } from '../../../components/common/Card.tsx';
import { PageHeroBanner } from '../../../components/common/PageHeroBanner.tsx';
import { EmptyState } from '../../../components/common/EmptyState.tsx';
import { ConfirmationModal } from '../../../components/common/ConfirmationModal.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { api } from '../../../services/api.ts';
import { formatCurrency, formatDate, formatUnitPrice } from '../../../utils/formatters.ts';
import { InvestmentTransactionModal } from '../components/InvestmentTransactionModal.tsx';
import {
  INVESTMENT_TRANSACTION_TYPES,
  INVESTMENT_TRANSACTION_TYPE_META,
  INVESTMENT_TX_PAGE_SIZE_OPTIONS,
  InvestmentTxPageSize,
  InvestmentTransactionsViewState,
  createInitialInvestmentTransactionsState,
  investmentTransactionsReducer,
  buildInvestmentTransactionsQuery,
  getInvestmentTransactionTypeMeta,
  formatInvestmentTransactionDisplay,
  formatInvestmentAccountFilterLabel,
  hasActiveInvestmentTxFilters,
} from '../utils/investmentTransactionTypes.ts';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Coins,
  Percent,
  Receipt,
  Plus,
  Search,
  Loader2,
  AlertCircle,
  RefreshCw,
  Clock,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  GitBranch,
  Sparkles,
} from 'lucide-react';

interface InvestmentTransactionsViewProps {
  onTransactionReversed?: () => void;
}

const isReversalSupported = (type: string) => {
  return ['BUY', 'SELL', 'DIVIDEND', 'INTEREST', 'FEE', 'BONUS', 'SPLIT'].includes(type);
};

export const InvestmentTransactionTypeBadge: React.FC<{ type: string }> = ({ type }) => {
  const meta = getInvestmentTransactionTypeMeta(type);

  const renderIcon = () => {
    switch (meta.type) {
      case 'BUY':
        return <ArrowDownLeft className="w-3 h-3" />;
      case 'SELL':
        return <ArrowUpRight className="w-3 h-3" />;
      case 'DIVIDEND':
        return <Coins className="w-3 h-3" />;
      case 'INTEREST':
        return <Percent className="w-3 h-3" />;
      case 'FEE':
        return <Receipt className="w-3 h-3" />;
      case 'BONUS':
      case 'RIGHTS_ISSUE':
      case 'RIGHTS_SUBSCRIPTION':
        return <Sparkles className="w-3 h-3" />;
      case 'SPLIT':
      case 'MERGER':
      case 'DEMERGER':
      case 'SPIN_OFF':
        return <GitBranch className="w-3 h-3" />;
      default:
        return null;
    }
  };

  return (
    <Badge variant={meta.badgeVariant} size="sm">
      {renderIcon()} {meta.label}
    </Badge>
  );
};

export interface InvestmentTransactionsLedgerContentProps {
  state: InvestmentTransactionsViewState;
  accounts: InvestmentAccount[];
  instruments: InvestmentInstrument[];
  onSearchInputChange: (value: string) => void;
  onTypeFilterChange: (value: string) => void;
  onAccountFilterChange: (value: string) => void;
  onInstrumentFilterChange: (value: string) => void;
  onPageSizeChange: (size: InvestmentTxPageSize) => void;
  onPrevPage: () => void;
  onNextPage: () => void;
  onClearFilters: () => void;
  onRetry: () => void;
  onOpenRecordModal: () => void;
  onRequestReverse: (tx: InvestmentTransaction) => void;
}

export const InvestmentTransactionsLedgerContent: React.FC<
  InvestmentTransactionsLedgerContentProps
> = ({
  state,
  accounts,
  instruments,
  onSearchInputChange,
  onTypeFilterChange,
  onAccountFilterChange,
  onInstrumentFilterChange,
  onPageSizeChange,
  onPrevPage,
  onNextPage,
  onClearFilters,
  onRetry,
  onOpenRecordModal,
  onRequestReverse,
}) => {
  const activeFilters = hasActiveInvestmentTxFilters(state);

  if (state.isLoading && !state.hasLoadedOnce) {
    return (
      <div className="py-20 flex flex-col items-center justify-center text-slate-400">
        <Loader2 className="w-8 h-8 animate-spin text-violet-500 mb-3" />
        <p className="text-sm font-medium">Loading investment trade ledger...</p>
      </div>
    );
  }

  if (state.errorMsg && !activeFilters && state.total === 0 && state.items.length === 0) {
    return (
      <Card
        variant="error"
        padding="lg"
        radius="2xl"
        className="p-8 text-center space-y-4 max-w-xl mx-auto my-8"
      >
        <AlertCircle className="w-10 h-10 text-rose-500 dark:text-rose-400 mx-auto" />
        <h3 className="text-base font-semibold text-slate-900 dark:text-white">
          Error loading transactions
        </h3>
        <p className="text-xs text-rose-700 dark:text-rose-300">{state.errorMsg}</p>
        <Button
          onClick={onRetry}
          variant="outline"
          size="sm"
          leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
        >
          Try Again
        </Button>
      </Card>
    );
  }

  const showEmptyLedger =
    !state.isLoading && !state.errorMsg && !activeFilters && state.total === 0;

  const rangeStart = state.total > 0 ? Math.min((state.page - 1) * state.pageSize + 1, state.total) : 0;
  const rangeEnd = state.total > 0 ? Math.min(state.page * state.pageSize, state.total) : 0;

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <PageHeroBanner
        kicker="Investment Audit Trail"
        title="Investment Transactions"
        subtitle="Complete audit trail of buy/sell orders, dividend payouts, corporate actions, and platform fees."
        actions={
          <Button
            variant="heroPrimary"
            size="sm"
            onClick={onOpenRecordModal}
            leftIcon={<Plus className="w-4 h-4" />}
          >
            Record Transaction
          </Button>
        }
      />

      {showEmptyLedger ? (
        <EmptyState
          icon={<Clock className="w-7 h-7 text-violet-500 dark:text-violet-400" />}
          title="No investment transactions yet"
          description="Record your buy orders, sell proceeds, or dividend distributions to maintain a verifiable ledger."
          actionLabel="Record Transaction"
          onAction={onOpenRecordModal}
        />
      ) : (
        <>
          {/* Filters Bar */}
          <Card
            variant="default"
            padding="sm"
            radius="2xl"
            className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3"
          >
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                aria-label="Search investment transactions"
                placeholder="Search instrument, symbol, or notes..."
                value={state.searchInput}
                onChange={(e) => onSearchInputChange(e.target.value)}
                className="w-full pl-9 pr-3 py-2 bg-white dark:bg-black/40 border border-slate-200/90 dark:border-white/[0.08] rounded-[4px] text-xs text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-violet-500/60"
              />
            </div>

            <div className="grid grid-cols-1 sm:flex sm:flex-wrap items-center gap-2">
              {/* Type Filter — all 13 canonical persisted transaction types */}
              <select
                aria-label="Filter by transaction type"
                value={state.selectedType}
                onChange={(e) => onTypeFilterChange(e.target.value)}
                className="w-full sm:w-auto px-3.5 py-2 bg-white dark:bg-black/40 border border-slate-200/90 dark:border-white/[0.08] rounded-[4px] text-xs font-semibold text-slate-900 dark:text-slate-200 focus:outline-none focus:border-violet-500/60 cursor-pointer"
              >
                <option value="ALL">All Transaction Types</option>
                {INVESTMENT_TRANSACTION_TYPES.map((txType) => (
                  <option key={txType} value={txType}>
                    {INVESTMENT_TRANSACTION_TYPE_META[txType].label}
                  </option>
                ))}
              </select>

              {/* Account Filter — includes archived accounts labelled (Archived) */}
              <select
                aria-label="Filter by investment account"
                value={state.selectedAccountId}
                onChange={(e) => onAccountFilterChange(e.target.value)}
                className="w-full sm:w-auto px-3.5 py-2 bg-white dark:bg-black/40 border border-slate-200/90 dark:border-white/[0.08] rounded-[4px] text-xs font-semibold text-slate-900 dark:text-slate-200 focus:outline-none focus:border-violet-500/60 cursor-pointer"
              >
                <option value="ALL">All Accounts</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {formatInvestmentAccountFilterLabel(a)}
                  </option>
                ))}
              </select>

              {/* Instrument Filter — includes archived instruments for historical lookups */}
              <select
                aria-label="Filter by instrument"
                value={state.selectedInstrumentId}
                onChange={(e) => onInstrumentFilterChange(e.target.value)}
                className="w-full sm:w-auto sm:max-w-[220px] px-3.5 py-2 bg-white dark:bg-black/40 border border-slate-200/90 dark:border-white/[0.08] rounded-[4px] text-xs font-semibold text-slate-900 dark:text-slate-200 focus:outline-none focus:border-violet-500/60 cursor-pointer"
              >
                <option value="ALL">All Instruments</option>
                {instruments.map((inst) => (
                  <option key={inst.id} value={inst.id}>
                    {formatInvestmentAccountFilterLabel({
                      name: inst.symbol ? `${inst.name} (${inst.symbol})` : inst.name,
                      isActive: inst.isActive,
                    })}
                  </option>
                ))}
              </select>

              {activeFilters && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={onClearFilters}
                  className="text-xs w-full sm:w-auto"
                >
                  Clear Filters
                </Button>
              )}
            </div>
          </Card>

          {/* Content Area: Loading / Error / Filtered Empty / Paginated Table */}
          {state.isLoading ? (
            <Card
              variant="default"
              padding="lg"
              radius="2xl"
              className="py-16 flex flex-col items-center justify-center text-slate-400"
            >
              <Loader2 className="w-6 h-6 animate-spin text-violet-500 mb-2.5" />
              <p className="text-xs font-medium">Updating investment transactions...</p>
            </Card>
          ) : state.errorMsg ? (
            <Card
              variant="error"
              padding="lg"
              radius="2xl"
              className="p-8 text-center space-y-4"
            >
              <AlertCircle className="w-8 h-8 text-rose-500 dark:text-rose-400 mx-auto" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                Error loading transactions
              </h3>
              <p className="text-xs text-rose-700 dark:text-rose-300">{state.errorMsg}</p>
              <Button
                onClick={onRetry}
                variant="outline"
                size="sm"
                leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
              >
                Try Again
              </Button>
            </Card>
          ) : state.items.length === 0 ? (
            <Card
              variant="default"
              padding="none"
              radius="2xl"
              className="p-8 text-center space-y-3"
            >
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No transactions match your search & filter criteria.
              </p>
              {activeFilters && (
                <div>
                  <Button type="button" variant="outline" size="sm" onClick={onClearFilters}>
                    Reset Filters
                  </Button>
                </div>
              )}
            </Card>
          ) : (
            <Card variant="default" padding="none" radius="2xl" className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[860px] text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200/80 dark:border-white/[0.08] bg-[#F9FAFC] dark:bg-black/30 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      <th className="py-3.5 px-4">Date</th>
                      <th className="py-3.5 px-3">Type</th>
                      <th className="py-3.5 px-3">Instrument</th>
                      <th className="py-3.5 px-3">Account</th>
                      <th className="py-3.5 px-3 text-right">Units / Price</th>
                      <th className="py-3.5 px-3 text-right">Fees & Taxes</th>
                      <th className="py-3.5 px-4 text-right">Net Settlement</th>
                      <th className="py-3.5 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="bg-white dark:bg-[#0F1118] divide-y divide-slate-100 dark:divide-white/[0.05] text-xs">
                    {state.items.map((tx) => {
                      const totalFees = parseFloat(tx.fees || '0') + parseFloat(tx.taxes || '0');
                      const hasUnits = tx.quantity && Math.abs(parseFloat(tx.quantity)) > 0;
                      const canReverse = isReversalSupported(tx.transactionType);
                      const valueDisplay = formatInvestmentTransactionDisplay(tx);

                      return (
                        <tr
                          key={tx.id}
                          className="hover:bg-[#F9FAFC] dark:hover:bg-white/[0.03] transition-colors"
                        >
                          {/* Date */}
                          <td className="py-3.5 px-4 font-mono text-slate-700 dark:text-slate-300 whitespace-nowrap">
                            {formatDate(tx.transactionDate)}
                          </td>

                          {/* Type */}
                          <td className="py-3.5 px-3 whitespace-nowrap">
                            <InvestmentTransactionTypeBadge type={tx.transactionType} />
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
                              valueDisplay.isUnitDisplay ? (
                                <span className="font-semibold text-slate-900 dark:text-white">
                                  {tx.quantity}
                                </span>
                              ) : (
                                <>
                                  <span className="font-semibold text-slate-900 dark:text-white">
                                    {tx.quantity}
                                  </span>{' '}
                                  @ {formatUnitPrice(tx.price)}
                                </>
                              )
                            ) : (
                              '—'
                            )}
                          </td>

                          {/* Fees & Taxes */}
                          <td className="py-3.5 px-3 text-right font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            {totalFees > 0 ? formatCurrency(totalFees) : '₹0.00'}
                          </td>

                          {/* Net Settlement / Corporate Action Unit Change */}
                          <td className="py-3.5 px-4 text-right whitespace-nowrap">
                            <span
                              className={`font-mono font-bold block ${
                                valueDisplay.isUnitDisplay
                                  ? 'text-violet-700 dark:text-violet-300'
                                  : tx.transactionType === 'SELL' ||
                                      tx.transactionType === 'DIVIDEND' ||
                                      tx.transactionType === 'INTEREST'
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {valueDisplay.primaryText}
                            </span>
                            {valueDisplay.isUnitDisplay && valueDisplay.secondaryText && (
                              <span className="text-[10px] text-slate-500 dark:text-slate-400 block mt-0.5">
                                {valueDisplay.secondaryText}
                              </span>
                            )}
                            {tx.transactionType === 'SELL' &&
                              tx.realizedPnl !== null &&
                              tx.realizedPnl !== undefined && (
                                <span
                                  className={`text-[10px] font-mono font-medium block mt-0.5 ${
                                    parseFloat(tx.realizedPnl) >= 0
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : 'text-rose-600 dark:text-rose-400'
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
                                onClick={() => onRequestReverse(tx)}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[4px] text-xs font-medium text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-500/10 hover:bg-rose-100 dark:hover:bg-rose-500/20 border border-rose-200 dark:border-rose-500/20 transition-all cursor-pointer"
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

              {/* Server-Side Pagination Footer */}
              <div className="p-4 border-t border-slate-200 dark:border-white/[0.06] bg-slate-50 dark:bg-[#07080D]/60 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-400">
                <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 sm:gap-3">
                  <span>
                    Showing {rangeStart} to {rangeEnd} of {state.total} transactions
                  </span>
                  <select
                    aria-label="Rows per page"
                    value={state.pageSize}
                    onChange={(e) => onPageSizeChange(Number(e.target.value) as InvestmentTxPageSize)}
                    disabled={state.isLoading}
                    className="bg-white dark:bg-[#0F1118] border border-slate-200 dark:border-white/[0.08] text-xs text-slate-700 dark:text-slate-300 rounded-[4px] px-2 py-1.5 focus:outline-none cursor-pointer"
                  >
                    {INVESTMENT_TX_PAGE_SIZE_OPTIONS.map((size) => (
                      <option key={size} value={size}>
                        {size} / page
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    onClick={onPrevPage}
                    disabled={state.page <= 1 || state.isLoading}
                    variant="ghost"
                    size="sm"
                    leftIcon={<ChevronLeft className="w-3.5 h-3.5" />}
                    className="min-h-[36px]"
                  >
                    Previous
                  </Button>

                  <span className="px-3 py-1.5 bg-white dark:bg-[#0F1118] border border-slate-200 dark:border-white/[0.08] rounded-[4px] font-mono text-slate-800 dark:text-slate-200">
                    Page {state.page} of {state.totalPages}
                  </span>

                  <Button
                    type="button"
                    onClick={onNextPage}
                    disabled={state.page >= state.totalPages || state.isLoading}
                    variant="ghost"
                    size="sm"
                    rightIcon={<ChevronRight className="w-3.5 h-3.5" />}
                    className="min-h-[36px]"
                  >
                    Next
                  </Button>
                </div>
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  );
};

export const InvestmentTransactionsView: React.FC<InvestmentTransactionsViewProps> = ({
  onTransactionReversed,
}) => {
  const [state, dispatch] = useReducer(
    investmentTransactionsReducer,
    undefined,
    createInitialInvestmentTransactionsState
  );
  const [accounts, setAccounts] = useState<InvestmentAccount[]>([]);
  const [instruments, setInstruments] = useState<InvestmentInstrument[]>([]);

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);

  // Delete & Reverse Confirmation State
  const [txToReverse, setTxToReverse] = useState<InvestmentTransaction | null>(null);
  const [isReversing, setIsReversing] = useState(false);

  // Request safety refs (monotonic ID + duplicate in-flight guard)
  const requestIdRef = useRef(0);
  const inFlightKeyRef = useRef<string | null>(null);

  const { success, error: toastError } = useToast();

  // Debounce search input (280ms) before triggering server fetch & page-1 reset
  useEffect(() => {
    const timer = setTimeout(() => {
      dispatch({ type: 'APPLY_DEBOUNCED_SEARCH', value: state.searchInput });
    }, 280);
    return () => clearTimeout(timer);
  }, [state.searchInput]);

  // Load filter options (includeInactive = true so archived accounts/instruments remain filterable for history)
  const loadFilterOptions = useCallback(async () => {
    try {
      const [accs, insts] = await Promise.all([
        api.investments.getAccounts(true),
        api.investments.getInstruments({ includeInactive: true }),
      ]);
      setAccounts(accs || []);
      setInstruments(insts || []);
    } catch {
      // Non-fatal: table fetch surfaces primary error
    }
  }, []);

  useEffect(() => {
    loadFilterOptions();
  }, [loadFilterOptions]);

  const fetchTransactionsPage = useCallback(
    async (force = false) => {
      const query = buildInvestmentTransactionsQuery({
        search: state.debouncedSearch,
        transactionType: state.selectedType,
        investmentAccountId: state.selectedAccountId,
        instrumentId: state.selectedInstrumentId,
        page: state.page,
        limit: state.pageSize,
      });

      const requestKey = JSON.stringify(query);
      if (!force && inFlightKeyRef.current === requestKey) {
        return;
      }

      const requestId = ++requestIdRef.current;
      inFlightKeyRef.current = requestKey;
      dispatch({ type: 'FETCH_START', requestId });

      try {
        const res = await api.investments.getTransactions(query);
        if (requestId === requestIdRef.current) {
          inFlightKeyRef.current = null;
        }
        dispatch({ type: 'FETCH_SUCCESS', requestId, response: res });
      } catch (err: any) {
        if (requestId === requestIdRef.current) {
          inFlightKeyRef.current = null;
        }
        const msg = err?.message || 'Failed to load investment transactions';
        dispatch({ type: 'FETCH_ERROR', requestId, error: msg });
        if (requestId === requestIdRef.current) {
          toastError(msg);
        }
      }
    },
    [
      state.debouncedSearch,
      state.selectedType,
      state.selectedAccountId,
      state.selectedInstrumentId,
      state.page,
      state.pageSize,
      toastError,
    ]
  );

  useEffect(() => {
    fetchTransactionsPage(false);
  }, [fetchTransactionsPage]);

  const handleConfirmReverse = async () => {
    if (!txToReverse || isReversing) return;
    setIsReversing(true);
    try {
      await api.investments.deleteTransaction(txToReverse.id);
      success('Investment transaction deleted and effects reversed successfully.');
      setTxToReverse(null);
      await fetchTransactionsPage(true);
      if (onTransactionReversed) {
        onTransactionReversed();
      }
    } catch (err: any) {
      toastError(err?.message || 'Failed to reverse investment transaction');
    } finally {
      setIsReversing(false);
    }
  };

  const handleTransactionCreated = async () => {
    await Promise.all([loadFilterOptions(), fetchTransactionsPage(true)]);
  };

  return (
    <>
      <InvestmentTransactionsLedgerContent
        state={state}
        accounts={accounts}
        instruments={instruments}
        onSearchInputChange={(value) => dispatch({ type: 'SET_SEARCH_INPUT', value })}
        onTypeFilterChange={(value) => dispatch({ type: 'SET_TYPE_FILTER', value })}
        onAccountFilterChange={(value) => dispatch({ type: 'SET_ACCOUNT_FILTER', value })}
        onInstrumentFilterChange={(value) => dispatch({ type: 'SET_INSTRUMENT_FILTER', value })}
        onPageSizeChange={(value) => dispatch({ type: 'SET_PAGE_SIZE', value })}
        onPrevPage={() => dispatch({ type: 'GO_PREV_PAGE' })}
        onNextPage={() => dispatch({ type: 'GO_NEXT_PAGE' })}
        onClearFilters={() => dispatch({ type: 'CLEAR_FILTERS' })}
        onRetry={() => fetchTransactionsPage(true)}
        onOpenRecordModal={() => setIsModalOpen(true)}
        onRequestReverse={(tx) => setTxToReverse(tx)}
      />

      {/* Transaction Modal */}
      <InvestmentTransactionModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSuccess={handleTransactionCreated}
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
    </>
  );
};

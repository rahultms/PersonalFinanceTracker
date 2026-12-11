import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Transaction, TransactionType, Account, Category } from '../../../types/index.ts';
import { api } from '../../../services/api.ts';
import { formatCurrency, formatDate } from '../../../utils/formatters.ts';
import { useAuth } from '../../../context/AuthContext.tsx';
import { useToast } from '../../../components/common/Toast.tsx';
import { Button } from '../../../components/common/Button.tsx';
import { Badge } from '../../../components/common/Badge.tsx';
import { Input } from '../../../components/common/Input.tsx';
import { Select } from '../../../components/common/Select.tsx';
import { Card } from '../../../components/common/Card.tsx';
import { EmptyState } from '../../../components/common/EmptyState.tsx';
import { ConfirmationModal } from '../../../components/common/ConfirmationModal.tsx';
import { TransactionModal } from '../components/TransactionModal.tsx';
import {
  ArrowDownLeft,
  ArrowUpRight,
  ArrowLeftRight,
  Search,
  Filter,
  Edit2,
  Trash2,
  ReceiptText,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  ArrowUpDown,
} from 'lucide-react';

interface TransactionsViewProps {
  initialType?: TransactionType;
  initialAccountId?: string;
  initialCategoryId?: string;
}

type DatePreset = 'all' | 'today' | 'this_week' | 'this_month' | 'last_month' | 'custom';
type SortOption = 'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc';

/**
 * Computes YYYY-MM-DD date preset boundaries in the application's Asia/Kolkata (IST) business timezone,
 * independent of browser-local timezone.
 */
export function computeIstDatePresetRange(
  datePreset: DatePreset,
  referenceDate: Date = new Date(),
  customStartDate = '',
  customEndDate = ''
): { computedStartDate?: string; computedEndDate?: string } {
  if (datePreset === 'custom') {
    return {
      computedStartDate: customStartDate || undefined,
      computedEndDate: customEndDate || undefined,
    };
  }
  if (datePreset === 'all') {
    return { computedStartDate: undefined, computedEndDate: undefined };
  }

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(referenceDate);

  const year = Number(parts.find((p) => p.type === 'year')?.value);
  const month = Number(parts.find((p) => p.type === 'month')?.value);
  const day = Number(parts.find((p) => p.type === 'day')?.value);

  const formatUtcCalendarDate = (d: Date): string => {
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${dd}`;
  };

  const todayAnchor = new Date(Date.UTC(year, month - 1, day));
  const todayStr = formatUtcCalendarDate(todayAnchor);

  if (datePreset === 'today') {
    return { computedStartDate: todayStr, computedEndDate: todayStr };
  }
  if (datePreset === 'this_week') {
    const dayOfWeek = todayAnchor.getUTCDay(); // 0 is Sunday
    const diff = day - dayOfWeek + (dayOfWeek === 0 ? -6 : 1); // Monday start
    const monday = new Date(Date.UTC(year, month - 1, diff));
    return {
      computedStartDate: formatUtcCalendarDate(monday),
      computedEndDate: todayStr,
    };
  }
  if (datePreset === 'this_month') {
    const firstDay = new Date(Date.UTC(year, month - 1, 1));
    return {
      computedStartDate: formatUtcCalendarDate(firstDay),
      computedEndDate: todayStr,
    };
  }
  if (datePreset === 'last_month') {
    const firstDayLastMonth = new Date(Date.UTC(year, month - 2, 1));
    const lastDayLastMonth = new Date(Date.UTC(year, month - 1, 0));
    return {
      computedStartDate: formatUtcCalendarDate(firstDayLastMonth),
      computedEndDate: formatUtcCalendarDate(lastDayLastMonth),
    };
  }
  return { computedStartDate: undefined, computedEndDate: undefined };
}

export const TransactionsView: React.FC<TransactionsViewProps> = ({
  initialType,
  initialAccountId,
  initialCategoryId,
}) => {
  const { user } = useAuth();
  const { success, error: toastError } = useToast();

  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  // Filters State
  const [typeFilter, setTypeFilter] = useState<string>(initialType || 'ALL');
  const [accountFilter, setAccountFilter] = useState<string>(initialAccountId || 'ALL');
  const [categoryFilter, setCategoryFilter] = useState<string>(initialCategoryId || 'ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [sortBy, setSortBy] = useState<SortOption>('date_desc');
  const [datePreset, setDatePreset] = useState<DatePreset>('all');
  const [customStartDate, setCustomStartDate] = useState<string>('');
  const [customEndDate, setCustomEndDate] = useState<string>('');

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingTransaction, setEditingTransaction] = useState<Transaction | null>(null);
  const [modalDefaultType, setModalDefaultType] = useState<TransactionType>('EXPENSE');
  const [transactionToDelete, setTransactionToDelete] = useState<Transaction | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const currency = user?.currency || 'INR';

  // Debounce search query
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery);
      setCurrentPage(1);
    }, 280);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Compute Asia/Kolkata (IST) YYYY-MM-DD date strings based on preset
  const { computedStartDate, computedEndDate } = useMemo(
    () => computeIstDatePresetRange(datePreset, new Date(), customStartDate, customEndDate),
    [datePreset, customStartDate, customEndDate]
  );

  // Load auxiliary account and category filters once
  useEffect(() => {
    Promise.all([api.accounts.getAll(), api.categories.getAll()])
      .then(([accs, cats]) => {
        setAccounts(accs);
        setCategories(cats);
      })
      .catch((err) => {
        toastError(err.message || 'Failed to load options');
      });
  }, []);

  const loadTransactions = async () => {
    setIsLoading(true);
    try {
      const res = await api.transactions.getAll({
        type: typeFilter !== 'ALL' ? typeFilter : undefined,
        accountId: accountFilter !== 'ALL' ? accountFilter : undefined,
        categoryId: categoryFilter !== 'ALL' ? categoryFilter : undefined,
        search: debouncedSearch ? debouncedSearch : undefined,
        startDate: computedStartDate,
        endDate: computedEndDate,
        sortBy,
        page: currentPage,
        limit: pageSize,
      });

      setTransactions(res.items);
      setTotalCount(res.total);
      setTotalPages(res.totalPages);
    } catch (err: any) {
      toastError(err.message || 'Failed to load transaction records');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadTransactions();
  }, [
    typeFilter,
    accountFilter,
    categoryFilter,
    debouncedSearch,
    computedStartDate,
    computedEndDate,
    sortBy,
    currentPage,
    pageSize,
  ]);

  const handleAddNew = (type: TransactionType = 'EXPENSE') => {
    setEditingTransaction(null);
    setModalDefaultType(type);
    setIsModalOpen(true);
  };

  const handleEdit = (tx: Transaction) => {
    if (tx.investmentTransactionId) return;
    setEditingTransaction(tx);
    setIsModalOpen(true);
  };

  const handleRequestDelete = (tx: Transaction) => {
    if (tx.investmentTransactionId) return;
    setTransactionToDelete(tx);
  };

  const handleConfirmDelete = async () => {
    if (!transactionToDelete || isDeleting) return;
    setIsDeleting(true);
    try {
      const res = await api.transactions.delete(transactionToDelete.id);
      success(res?.message || 'Transaction deleted and account balance updated.');
      setTransactionToDelete(null);
      await loadTransactions();
    } catch (err: any) {
      toastError(err.message || 'Failed to delete transaction');
    } finally {
      setIsDeleting(false);
    }
  };

  const resetFilters = () => {
    setTypeFilter('ALL');
    setAccountFilter('ALL');
    setCategoryFilter('ALL');
    setSearchQuery('');
    setDebouncedSearch('');
    setDatePreset('all');
    setCustomStartDate('');
    setCustomEndDate('');
    setSortBy('date_desc');
    setCurrentPage(1);
  };

  const isFiltered =
    typeFilter !== 'ALL' ||
    accountFilter !== 'ALL' ||
    categoryFilter !== 'ALL' ||
    searchQuery !== '' ||
    datePreset !== 'all' ||
    sortBy !== 'date_desc';

  // Filtered categories according to selected type (if not ALL or TRANSFER)
  const availableCategories = useMemo(() => {
    if (typeFilter === 'INCOME') return categories.filter((c) => c.type === 'INCOME');
    if (typeFilter === 'EXPENSE') return categories.filter((c) => c.type === 'EXPENSE');
    return categories;
  }, [categories, typeFilter]);

  // Totals for current viewed batch
  const batchIncome = transactions
    .filter((t) => t.type === 'INCOME')
    .reduce((sum, t) => sum + parseFloat(t.amount || '0'), 0);
  const batchExpense = transactions
    .filter((t) => t.type === 'EXPENSE')
    .reduce((sum, t) => sum + parseFloat(t.amount || '0'), 0);

  return (
    <div className="space-y-6 text-left pb-12">
      {/* Top Banner & Quick Action Buttons */}
      <Card variant="default" padding="lg" radius="3xl" className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Ledger & Cashflow History
          </span>
          <h2 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white tracking-tight mt-1">
            Transactions
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            ACID-compliant double-entry ledger tracking all inflows, outflows, and account transfers
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            onClick={() => handleAddNew('INCOME')}
            size="sm"
            variant="glass"
            leftIcon={<ArrowDownLeft className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />}
            className="border-emerald-500/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10 min-h-[44px] sm:min-h-[38px]"
          >
            + Income
          </Button>
          <Button
            onClick={() => handleAddNew('EXPENSE')}
            size="sm"
            variant="glass"
            leftIcon={<ArrowUpRight className="w-4 h-4 text-rose-600 dark:text-rose-400" />}
            className="border-rose-500/30 text-rose-700 dark:text-rose-300 hover:bg-rose-500/10 min-h-[44px] sm:min-h-[38px]"
          >
            + Expense
          </Button>
          <Button
            onClick={() => handleAddNew('TRANSFER')}
            size="sm"
            variant="glass"
            leftIcon={<ArrowLeftRight className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />}
            className="border-cyan-500/30 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-500/10 min-h-[44px] sm:min-h-[38px]"
          >
            Transfer
          </Button>
        </div>
      </Card>

      {/* Filters & Search Control Bar */}
      <Card variant="default" padding="none" radius="3xl" className="p-4 sm:p-5 space-y-4">
        {/* Row 1: Search, Type, Account, Category, Sort */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {/* Search */}
          <div className="lg:col-span-2">
            <Input
              placeholder="Search description, notes, category, account..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              leftIcon={<Search className="w-4 h-4 text-slate-400" />}
            />
          </div>

          {/* Type Filter */}
          <Select
            value={typeFilter}
            onChange={(e) => {
              setTypeFilter(e.target.value);
              setCurrentPage(1);
            }}
            options={[
              { value: 'ALL', label: 'All Types (All Flows)' },
              { value: 'INCOME', label: 'Income Only' },
              { value: 'EXPENSE', label: 'Expenses Only' },
              { value: 'TRANSFER', label: 'Transfers Only' },
            ]}
          />

          {/* Account Filter */}
          <Select
            value={accountFilter}
            onChange={(e) => {
              setAccountFilter(e.target.value);
              setCurrentPage(1);
            }}
          >
            <option value="ALL">All Accounts</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({a.type})
              </option>
            ))}
          </Select>

          {/* Category Filter */}
          <Select
            value={categoryFilter}
            onChange={(e) => {
              setCategoryFilter(e.target.value);
              setCurrentPage(1);
            }}
          >
            <option value="ALL">All Categories</option>
            {availableCategories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.type})
              </option>
            ))}
          </Select>
        </div>

        {/* Row 2: Date Range Presets & Sorting */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-200 dark:border-white/[0.06]">
          {/* Date Range Buttons */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider mr-1 hidden sm:inline">
              Period:
            </span>
            {(
              [
                { id: 'all', label: 'All Time' },
                { id: 'today', label: 'Today' },
                { id: 'this_week', label: 'This Week' },
                { id: 'this_month', label: 'This Month' },
                { id: 'last_month', label: 'Last Month' },
                { id: 'custom', label: 'Custom' },
              ] as const
            ).map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  setDatePreset(preset.id);
                  setCurrentPage(1);
                }}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-all cursor-pointer min-h-[36px] sm:min-h-[28px] ${
                  datePreset === preset.id
                    ? 'bg-violet-600/15 text-violet-700 dark:text-violet-300 border border-violet-500/40 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#181B26]'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>

          {/* Sorting & Reset */}
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1.5">
              <ArrowUpDown className="w-3.5 h-3.5 text-slate-400" />
              <select
                value={sortBy}
                onChange={(e) => {
                  setSortBy(e.target.value as SortOption);
                  setCurrentPage(1);
                }}
                className="bg-white dark:bg-[#07080D] border border-slate-200 dark:border-white/[0.08] text-xs text-slate-800 dark:text-slate-200 rounded-xl px-2.5 py-1.5 focus:outline-none focus:border-violet-500 cursor-pointer min-h-[36px] sm:min-h-[28px]"
              >
                <option value="date_desc">Newest First</option>
                <option value="date_asc">Oldest First</option>
                <option value="amount_desc">Highest Amount</option>
                <option value="amount_asc">Lowest Amount</option>
              </select>
            </div>

            {isFiltered && (
              <Button
                onClick={resetFilters}
                variant="ghost"
                size="sm"
                leftIcon={<RotateCcw className="w-3.5 h-3.5" />}
                className="text-xs text-slate-500 hover:text-rose-600 dark:text-slate-400 dark:hover:text-rose-400 min-h-[36px] sm:min-h-[28px]"
              >
                Reset
              </Button>
            )}
          </div>
        </div>

        {/* Row 3: Custom Date Picker (if selected) */}
        {datePreset === 'custom' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-200 dark:border-white/[0.06]">
            <Input
              label="Start Date"
              type="date"
              value={customStartDate}
              onChange={(e) => {
                setCustomStartDate(e.target.value);
                setCurrentPage(1);
              }}
            />
            <Input
              label="End Date"
              type="date"
              value={customEndDate}
              onChange={(e) => {
                setCustomEndDate(e.target.value);
                setCurrentPage(1);
              }}
            />
          </div>
        )}
      </Card>

      {/* Mini Stats for Filtered Selection */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Card variant="default" padding="sm" radius="2xl">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 block mb-0.5">
            Total Results
          </span>
          <span className="text-base font-bold text-slate-900 dark:text-white font-mono">{totalCount}</span>
        </Card>
        <Card variant="default" padding="sm" radius="2xl">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-400 block mb-0.5">
            Page Inflow
          </span>
          <span className="text-base font-bold text-emerald-600 dark:text-emerald-300 font-mono">
            +{formatCurrency(batchIncome.toFixed(2), currency)}
          </span>
        </Card>
        <Card variant="default" padding="sm" radius="2xl">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-rose-600 dark:text-rose-400 block mb-0.5">
            Page Outflow
          </span>
          <span className="text-base font-bold text-rose-600 dark:text-rose-300 font-mono">
            -{formatCurrency(batchExpense.toFixed(2), currency)}
          </span>
        </Card>
        <Card variant="default" padding="sm" radius="2xl">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 block mb-0.5">
            Page Net Cashflow
          </span>
          <span
            className={`text-base font-bold font-mono ${
              batchIncome - batchExpense >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {formatCurrency((batchIncome - batchExpense).toFixed(2), currency)}
          </span>
        </Card>
      </div>

      {/* Transactions Table & Mobile Cards */}
      <Card variant="default" padding="none" radius="3xl" className="overflow-hidden">
        {isLoading ? (
          <div className="p-8 space-y-4 animate-pulse">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <div key={i} className="h-12 bg-slate-100 dark:bg-[#181B26] rounded-xl" />
            ))}
          </div>
        ) : transactions.length === 0 ? (
          <EmptyState
            icon={<ReceiptText className="w-6 h-6 text-violet-600 dark:text-violet-400" />}
            title="No Transactions Found"
            description={
              isFiltered
                ? 'No transactions matched your active filters. Try adjusting your query or date range.'
                : 'No transaction history logged yet. Record your first transaction to initialize the ledger.'
            }
            actionLabel={isFiltered ? 'Reset Filters' : 'Record Transaction'}
            onAction={isFiltered ? resetFilters : () => handleAddNew('EXPENSE')}
          />
        ) : (
          <>
            {/* Desktop Table View */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-sm text-slate-700 dark:text-slate-300">
                <thead className="bg-slate-50 dark:bg-[#07080D]/80 text-slate-600 dark:text-slate-400 text-xs font-semibold uppercase tracking-wider border-b border-slate-200 dark:border-white/[0.06]">
                  <tr>
                    <th className="py-3.5 px-4 sm:px-6">Date</th>
                    <th className="py-3.5 px-4">Description</th>
                    <th className="py-3.5 px-4">Account</th>
                    <th className="py-3.5 px-4">Category</th>
                    <th className="py-3.5 px-4 text-right">Amount</th>
                    <th className="py-3.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-white/[0.04]">
                  {transactions.map((tx) => {
                    const isIncome = tx.type === 'INCOME';
                    const isTransfer = tx.type === 'TRANSFER';
                    const isInvestmentLinked = Boolean(tx.investmentTransactionId);

                    return (
                      <tr
                        key={tx.id}
                        className="hover:bg-slate-50/80 dark:hover:bg-white/[0.02] transition-colors group"
                      >
                        {/* Date */}
                        <td className="py-4 px-4 sm:px-6 whitespace-nowrap text-xs text-slate-500 dark:text-slate-400 font-mono">
                          {formatDate(tx.transactionDate)}
                        </td>

                        {/* Description & Type Icon */}
                        <td className="py-4 px-4 max-w-sm">
                          <div className="flex items-center gap-2.5">
                            <div
                              className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 border ${
                                isIncome
                                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'
                                  : isTransfer
                                  ? 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 border-cyan-500/20'
                                  : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20'
                              }`}
                            >
                              {isIncome ? (
                                <ArrowDownLeft className="w-3.5 h-3.5" />
                              ) : isTransfer ? (
                                <ArrowLeftRight className="w-3.5 h-3.5" />
                              ) : (
                                <ArrowUpRight className="w-3.5 h-3.5" />
                              )}
                            </div>
                            <div className="truncate">
                              <div className="flex items-center gap-2">
                                <span className="font-medium text-slate-900 dark:text-slate-100 block truncate">
                                  {tx.description}
                                </span>
                                {isInvestmentLinked && (
                                  <Badge variant="violet" size="sm">
                                    Investment-linked
                                  </Badge>
                                )}
                              </div>
                              {tx.notes && (
                                <span className="text-[11px] text-slate-500 dark:text-slate-400 block truncate">
                                  {tx.notes}
                                </span>
                              )}
                            </div>
                          </div>
                        </td>

                        {/* Account */}
                        <td className="py-4 px-4 whitespace-nowrap text-xs text-slate-700 dark:text-slate-300">
                          {tx.accountName || 'Account'}
                          {isTransfer && tx.destinationAccountName && (
                            <span className="text-slate-500 dark:text-slate-400 font-mono"> → {tx.destinationAccountName}</span>
                          )}
                        </td>

                        {/* Category */}
                        <td className="py-4 px-4 whitespace-nowrap">
                          {tx.categoryName ? (
                            <span
                              className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium"
                              style={{
                                backgroundColor: `${tx.categoryColor || '#8B5CF6'}15`,
                                color: tx.categoryColor || '#A78BFA',
                              }}
                            >
                              {tx.categoryName}
                            </span>
                          ) : (
                            <span className="text-slate-500 dark:text-slate-400 text-xs">
                              {isTransfer ? 'Account Transfer' : 'Uncategorized'}
                            </span>
                          )}
                        </td>

                        {/* Amount */}
                        <td className="py-4 px-4 text-right whitespace-nowrap">
                          <span
                            className={`font-mono font-bold text-sm ${
                              isIncome
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : isTransfer
                                ? 'text-cyan-600 dark:text-cyan-400'
                                : 'text-slate-900 dark:text-slate-100'
                            }`}
                          >
                            {isIncome ? '+' : isTransfer ? '⇄ ' : '-'}
                            {formatCurrency(tx.amount, currency)}
                          </span>
                        </td>

                        {/* Actions */}
                        <td className="py-4 px-4 text-right whitespace-nowrap">
                          <div className="flex items-center justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => handleEdit(tx)}
                              disabled={isInvestmentLinked}
                              className={`inline-flex items-center justify-center w-9 h-9 rounded-lg transition-colors ${
                                isInvestmentLinked
                                  ? 'text-slate-300 dark:text-slate-600 cursor-not-allowed opacity-50'
                                  : 'text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:text-white dark:hover:bg-white/[0.06] cursor-pointer'
                              }`}
                              title={
                                isInvestmentLinked
                                  ? 'Investment-linked transactions must be managed from the Investments module'
                                  : 'Edit Transaction'
                              }
                              aria-label={
                                isInvestmentLinked
                                  ? 'Edit disabled for investment-linked transaction'
                                  : 'Edit transaction'
                              }
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRequestDelete(tx)}
                              disabled={isInvestmentLinked}
                              className={`inline-flex items-center justify-center w-9 h-9 rounded-lg transition-colors ${
                                isInvestmentLinked
                                  ? 'text-slate-300 dark:text-slate-600 cursor-not-allowed opacity-50'
                                  : 'text-rose-500/80 hover:text-rose-600 hover:bg-rose-500/10 dark:text-rose-400/80 dark:hover:text-rose-400 cursor-pointer'
                              }`}
                              title={
                                isInvestmentLinked
                                  ? 'Investment-linked transactions must be reversed from the Investments module'
                                  : 'Delete Transaction'
                              }
                              aria-label={
                                isInvestmentLinked
                                  ? 'Delete disabled for investment-linked transaction'
                                  : 'Delete transaction'
                              }
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Card List View */}
            <div className="md:hidden divide-y divide-slate-100 dark:divide-white/[0.04]">
              {transactions.map((tx) => {
                const isIncome = tx.type === 'INCOME';
                const isTransfer = tx.type === 'TRANSFER';
                const isInvestmentLinked = Boolean(tx.investmentTransactionId);

                return (
                  <div key={tx.id} className="p-4 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
                          isIncome
                            ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'
                            : isTransfer
                            ? 'bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 border-cyan-500/20'
                            : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/20'
                        }`}
                      >
                        {isIncome ? (
                          <ArrowDownLeft className="w-4 h-4" />
                        ) : isTransfer ? (
                          <ArrowLeftRight className="w-4 h-4" />
                        ) : (
                          <ArrowUpRight className="w-4 h-4" />
                        )}
                      </div>

                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">{tx.description}</p>
                          {isInvestmentLinked && (
                            <Badge variant="violet" size="sm">
                              Investment-linked
                            </Badge>
                          )}
                        </div>
                        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          <span>{formatDate(tx.transactionDate)}</span>
                          <span>•</span>
                          <span className="truncate">{tx.categoryName || tx.accountName}</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-col items-end shrink-0">
                      <span
                        className={`font-mono font-bold text-sm ${
                          isIncome
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : isTransfer
                            ? 'text-cyan-600 dark:text-cyan-400'
                            : 'text-slate-900 dark:text-slate-100'
                        }`}
                      >
                        {isIncome ? '+' : isTransfer ? '⇄ ' : '-'}
                        {formatCurrency(tx.amount, currency)}
                      </span>

                      <div className="flex items-center gap-1 mt-1">
                        <button
                          type="button"
                          onClick={() => handleEdit(tx)}
                          disabled={isInvestmentLinked}
                          className={`inline-flex items-center justify-center rounded-lg min-h-[44px] min-w-[44px] transition-colors ${
                            isInvestmentLinked
                              ? 'text-slate-300 dark:text-slate-600 cursor-not-allowed opacity-50'
                              : 'text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:text-white dark:hover:bg-white/[0.06] cursor-pointer'
                          }`}
                          title={
                            isInvestmentLinked
                              ? 'Investment-linked transactions must be managed from the Investments module'
                              : 'Edit Transaction'
                          }
                          aria-label={
                            isInvestmentLinked
                              ? 'Edit disabled for investment-linked transaction'
                              : 'Edit transaction'
                          }
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRequestDelete(tx)}
                          disabled={isInvestmentLinked}
                          className={`inline-flex items-center justify-center rounded-lg min-h-[44px] min-w-[44px] transition-colors ${
                            isInvestmentLinked
                              ? 'text-slate-300 dark:text-slate-600 cursor-not-allowed opacity-50'
                              : 'text-rose-500/80 hover:text-rose-600 hover:bg-rose-500/10 dark:text-rose-400/80 dark:hover:text-rose-400 cursor-pointer'
                          }`}
                          title={
                            isInvestmentLinked
                              ? 'Investment-linked transactions must be reversed from the Investments module'
                              : 'Delete Transaction'
                          }
                          aria-label={
                            isInvestmentLinked
                              ? 'Delete disabled for investment-linked transaction'
                              : 'Delete transaction'
                          }
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Pagination Controls Footer */}
            <div className="p-4 border-t border-slate-200 dark:border-white/[0.06] bg-slate-50 dark:bg-[#07080D]/60 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-400">
              <div className="flex items-center gap-3">
                <span>
                  Showing {Math.min((currentPage - 1) * pageSize + 1, totalCount)} to{' '}
                  {Math.min(currentPage * pageSize, totalCount)} of {totalCount} transactions
                </span>
                <select
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setCurrentPage(1);
                  }}
                  className="bg-white dark:bg-[#0F1118] border border-slate-200 dark:border-white/[0.08] text-xs text-slate-700 dark:text-slate-300 rounded-lg px-2 py-1.5 focus:outline-none"
                >
                  <option value={10}>10 / page</option>
                  <option value={25}>25 / page</option>
                  <option value={50}>50 / page</option>
                  <option value={100}>100 / page</option>
                </select>
              </div>

              <div className="flex items-center gap-1">
                <Button
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  disabled={currentPage === 1}
                  variant="ghost"
                  size="sm"
                  leftIcon={<ChevronLeft className="w-3.5 h-3.5" />}
                  className="min-h-[36px]"
                >
                  Prev
                </Button>

                <span className="px-3 py-1.5 bg-white dark:bg-[#0F1118] border border-slate-200 dark:border-white/[0.08] rounded-lg font-mono text-slate-800 dark:text-slate-200">
                  Page {currentPage} of {totalPages}
                </span>

                <Button
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  disabled={currentPage >= totalPages}
                  variant="ghost"
                  size="sm"
                  rightIcon={<ChevronRight className="w-3.5 h-3.5" />}
                  className="min-h-[36px]"
                >
                  Next
                </Button>
              </div>
            </div>
          </>
        )}
      </Card>

      {/* Transaction Modal */}
      <TransactionModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSuccess={loadTransactions}
        transactionToEdit={editingTransaction}
        defaultType={modalDefaultType}
      />

      {/* Delete Confirmation Modal */}
      <ConfirmationModal
        isOpen={Boolean(transactionToDelete)}
        onClose={() => {
          if (!isDeleting) setTransactionToDelete(null);
        }}
        onConfirm={handleConfirmDelete}
        isLoading={isDeleting}
        actionType="DELETE"
        title="Delete Transaction?"
        message={
          transactionToDelete
            ? `Are you sure you want to delete "${transactionToDelete.description}"? Account balance will be restored automatically.`
            : ''
        }
        confirmLabel="Delete Transaction"
      />
    </div>
  );
};

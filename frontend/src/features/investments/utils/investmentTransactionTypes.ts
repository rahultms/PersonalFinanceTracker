import type { BadgeVariant } from '../../../components/common/Badge.tsx';
import type {
  InvestmentTransaction,
  InvestmentTransactionListResponse,
  InvestmentTransactionType,
} from '../../../types/index.ts';
import { formatCurrency, formatUnitPrice } from '../../../utils/formatters.ts';

/**
 * Canonical 13 persisted investment transaction types — matches backend
 * VALID_INVESTMENT_TRANSACTION_TYPES in backend/src/utils/validation.ts.
 */
export const INVESTMENT_TRANSACTION_TYPES: readonly InvestmentTransactionType[] = [
  'BUY',
  'SELL',
  'DIVIDEND',
  'INTEREST',
  'FEE',
  'BONUS',
  'SPLIT',
  'RIGHTS_ISSUE',
  'RIGHTS_SUBSCRIPTION',
  'MERGER',
  'DEMERGER',
  'SPIN_OFF',
  'OTHER',
] as const;

export interface InvestmentTransactionTypeMeta {
  type: InvestmentTransactionType;
  label: string;
  badgeVariant: BadgeVariant;
  isNonCashCorporateAction: boolean;
  unitChangeLabel?: string;
}

export const INVESTMENT_TRANSACTION_TYPE_META: Record<
  InvestmentTransactionType,
  InvestmentTransactionTypeMeta
> = {
  BUY: {
    type: 'BUY',
    label: 'Buy',
    badgeVariant: 'emerald',
    isNonCashCorporateAction: false,
  },
  SELL: {
    type: 'SELL',
    label: 'Sell',
    badgeVariant: 'rose',
    isNonCashCorporateAction: false,
  },
  DIVIDEND: {
    type: 'DIVIDEND',
    label: 'Dividend',
    badgeVariant: 'cyan',
    isNonCashCorporateAction: false,
  },
  INTEREST: {
    type: 'INTEREST',
    label: 'Interest',
    badgeVariant: 'amber',
    isNonCashCorporateAction: false,
  },
  FEE: {
    type: 'FEE',
    label: 'Fee',
    badgeVariant: 'slate',
    isNonCashCorporateAction: false,
  },
  BONUS: {
    type: 'BONUS',
    label: 'Bonus Issue',
    badgeVariant: 'violet',
    isNonCashCorporateAction: true,
    unitChangeLabel: 'Bonus units',
  },
  SPLIT: {
    type: 'SPLIT',
    label: 'Stock Split',
    badgeVariant: 'indigo',
    isNonCashCorporateAction: true,
    unitChangeLabel: 'Split units',
  },
  RIGHTS_ISSUE: {
    type: 'RIGHTS_ISSUE',
    label: 'Rights Issue',
    badgeVariant: 'blue',
    isNonCashCorporateAction: true,
    unitChangeLabel: 'Rights units',
  },
  RIGHTS_SUBSCRIPTION: {
    type: 'RIGHTS_SUBSCRIPTION',
    label: 'Rights Subscription',
    badgeVariant: 'blue',
    isNonCashCorporateAction: false,
  },
  MERGER: {
    type: 'MERGER',
    label: 'Merger',
    badgeVariant: 'purple',
    isNonCashCorporateAction: true,
    unitChangeLabel: 'Merged units',
  },
  DEMERGER: {
    type: 'DEMERGER',
    label: 'Demerger',
    badgeVariant: 'purple',
    isNonCashCorporateAction: true,
    unitChangeLabel: 'Demerged units',
  },
  SPIN_OFF: {
    type: 'SPIN_OFF',
    label: 'Spin-Off',
    badgeVariant: 'violet',
    isNonCashCorporateAction: true,
    unitChangeLabel: 'Spin-off units',
  },
  OTHER: {
    type: 'OTHER',
    label: 'Other',
    badgeVariant: 'slate',
    isNonCashCorporateAction: false,
  },
};

/**
 * Resolves metadata for any persisted investment transaction type string.
 * Normalizes whitespace/case and falls back safely for unknown values.
 */
export function getInvestmentTransactionTypeMeta(
  type: string | null | undefined
): InvestmentTransactionTypeMeta {
  const normalized = (type || '').trim().toUpperCase();
  if (normalized in INVESTMENT_TRANSACTION_TYPE_META) {
    return INVESTMENT_TRANSACTION_TYPE_META[normalized as InvestmentTransactionType];
  }
  return {
    type: 'OTHER',
    label: type?.trim() || 'Other',
    badgeVariant: 'slate',
    isNonCashCorporateAction: false,
  };
}

/**
 * Formats a unit quantity cleanly without trailing fractional noise.
 * Returns null if the quantity is missing, non-numeric, or zero.
 */
export function formatInvestmentUnitQuantity(
  quantity: string | number | null | undefined
): { numeric: number; formatted: string; signedFormatted: string } | null {
  if (quantity === null || quantity === undefined) return null;
  const raw = String(quantity).trim();
  if (!raw) return null;
  const num = Number(raw);
  if (!Number.isFinite(num) || num === 0) return null;

  const absNum = Math.abs(num);
  // Preserve fractional precision up to 8 decimals while removing trailing zeros
  const absStr = absNum
    .toFixed(8)
    .replace(/\.?0+$/, '');
  const sign = num > 0 ? '+' : '-';
  return {
    numeric: num,
    formatted: `${num < 0 ? '-' : ''}${absStr}`,
    signedFormatted: `${sign}${absStr}`,
  };
}

export interface InvestmentTransactionValueDisplay {
  /** Primary headline value (cash currency for cash tx, unit delta for non-cash corporate actions). */
  primaryText: string;
  /** Secondary descriptor (e.g. "Bonus units", "10 units @ ₹100.00", or null). */
  secondaryText: string | null;
  /** True when primaryText represents a non-cash unit adjustment rather than a cash settlement. */
  isUnitDisplay: boolean;
}

/**
 * Formats transaction primary and secondary display values consistently across
 * HoldingDetailsModal, InvestmentsOverview, and InvestmentTransactionsView.
 *
 * Non-cash corporate actions (BONUS, SPLIT, RIGHTS_ISSUE, MERGER, DEMERGER, SPIN_OFF)
 * with zero cash settlement display unit changes instead of misleading ₹0.00.
 * Cash-based transactions always display their actual formatted currency amounts.
 */
export function formatInvestmentTransactionDisplay(
  tx: Pick<InvestmentTransaction, 'transactionType' | 'quantity' | 'price' | 'netAmount'>,
  currency = 'INR'
): InvestmentTransactionValueDisplay {
  const meta = getInvestmentTransactionTypeMeta(tx.transactionType);
  const netNum = Number(tx.netAmount ?? 0);
  const hasCashAmount = Number.isFinite(netNum) && Math.abs(netNum) > 0;
  const unitInfo = formatInvestmentUnitQuantity(tx.quantity);

  if (meta.isNonCashCorporateAction && !hasCashAmount) {
    if (unitInfo) {
      const unitWord = Math.abs(unitInfo.numeric) === 1 ? 'unit' : 'units';
      return {
        primaryText: `${unitInfo.signedFormatted} ${unitWord}`,
        secondaryText: meta.unitChangeLabel || 'Unit adjustment',
        isUnitDisplay: true,
      };
    }
    return {
      primaryText: meta.unitChangeLabel || 'Non-cash action',
      secondaryText: 'No cash settlement',
      isUnitDisplay: true,
    };
  }

  const cashFormatted = formatCurrency(tx.netAmount ?? '0', currency);
  const isTradeWithUnits =
    (meta.type === 'BUY' || meta.type === 'SELL' || meta.type === 'RIGHTS_SUBSCRIPTION') &&
    unitInfo !== null;

  if (isTradeWithUnits && unitInfo) {
    return {
      primaryText: cashFormatted,
      secondaryText: `${unitInfo.formatted} units @ ${formatUnitPrice(tx.price ?? '0', currency)}`,
      isUnitDisplay: false,
    };
  }

  if (meta.isNonCashCorporateAction && unitInfo) {
    const unitWord = Math.abs(unitInfo.numeric) === 1 ? 'unit' : 'units';
    return {
      primaryText: cashFormatted,
      secondaryText: `${unitInfo.signedFormatted} ${unitWord} • ${meta.unitChangeLabel || 'Unit adjustment'}`,
      isUnitDisplay: false,
    };
  }

  return {
    primaryText: cashFormatted,
    secondaryText: meta.label,
    isUnitDisplay: false,
  };
}

export const INVESTMENT_TX_PAGE_SIZE_OPTIONS = [25, 50, 100] as const;
export const DEFAULT_INVESTMENT_TX_PAGE_SIZE = 25;

export interface InvestmentTxFilterState {
  search: string;
  transactionType: string;
  investmentAccountId: string;
  instrumentId: string;
  page: number;
  limit: number;
}

/**
 * Pure query parameter builder for InvestmentTransactionsView -> api.investments.getTransactions.
 */
export function buildInvestmentTransactionsQuery(state: InvestmentTxFilterState) {
  const trimmedSearch = state.search.trim();
  return {
    page: state.page,
    limit: state.limit,
    search: trimmedSearch ? trimmedSearch : undefined,
    transactionType:
      state.transactionType && state.transactionType !== 'ALL'
        ? state.transactionType
        : undefined,
    investmentAccountId:
      state.investmentAccountId && state.investmentAccountId !== 'ALL'
        ? state.investmentAccountId
        : undefined,
    instrumentId:
      state.instrumentId && state.instrumentId !== 'ALL'
        ? state.instrumentId
        : undefined,
  };
}

/**
 * Formats an investment account option label for historical filter dropdowns,
 * appending "(Archived)" when isActive === false.
 */
export function formatInvestmentAccountFilterLabel(account: {
  name: string;
  isActive?: boolean;
}): string {
  return account.isActive === false ? `${account.name} (Archived)` : account.name;
}

export type InvestmentTxPageSize = (typeof INVESTMENT_TX_PAGE_SIZE_OPTIONS)[number];

export interface InvestmentTransactionsViewState {
  searchInput: string;
  debouncedSearch: string;
  selectedType: string;
  selectedAccountId: string;
  selectedInstrumentId: string;
  page: number;
  pageSize: InvestmentTxPageSize;
  items: InvestmentTransaction[];
  total: number;
  totalPages: number;
  isLoading: boolean;
  hasLoadedOnce: boolean;
  errorMsg: string | null;
  activeRequestId: number;
}

export type InvestmentTransactionsAction =
  | { type: 'SET_SEARCH_INPUT'; value: string }
  | { type: 'APPLY_DEBOUNCED_SEARCH'; value: string }
  | { type: 'SET_TYPE_FILTER'; value: string }
  | { type: 'SET_ACCOUNT_FILTER'; value: string }
  | { type: 'SET_INSTRUMENT_FILTER'; value: string }
  | { type: 'SET_PAGE_SIZE'; value: InvestmentTxPageSize }
  | { type: 'GO_PREV_PAGE' }
  | { type: 'GO_NEXT_PAGE' }
  | { type: 'SET_PAGE'; value: number }
  | { type: 'CLEAR_FILTERS' }
  | { type: 'FETCH_START'; requestId: number }
  | { type: 'FETCH_SUCCESS'; requestId: number; response: InvestmentTransactionListResponse }
  | { type: 'FETCH_ERROR'; requestId: number; error: string };

export function createInitialInvestmentTransactionsState(): InvestmentTransactionsViewState {
  return {
    searchInput: '',
    debouncedSearch: '',
    selectedType: 'ALL',
    selectedAccountId: 'ALL',
    selectedInstrumentId: 'ALL',
    page: 1,
    pageSize: DEFAULT_INVESTMENT_TX_PAGE_SIZE,
    items: [],
    total: 0,
    totalPages: 1,
    isLoading: true,
    hasLoadedOnce: false,
    errorMsg: null,
    activeRequestId: 0,
  };
}

export function investmentTransactionsReducer(
  state: InvestmentTransactionsViewState,
  action: InvestmentTransactionsAction
): InvestmentTransactionsViewState {
  switch (action.type) {
    case 'SET_SEARCH_INPUT':
      return { ...state, searchInput: action.value };

    case 'APPLY_DEBOUNCED_SEARCH':
      if (action.value.trim() === state.debouncedSearch.trim()) {
        return state;
      }
      return {
        ...state,
        debouncedSearch: action.value,
        page: 1,
      };

    case 'SET_TYPE_FILTER':
      if (action.value === state.selectedType) return state;
      return { ...state, selectedType: action.value, page: 1 };

    case 'SET_ACCOUNT_FILTER':
      if (action.value === state.selectedAccountId) return state;
      return { ...state, selectedAccountId: action.value, page: 1 };

    case 'SET_INSTRUMENT_FILTER':
      if (action.value === state.selectedInstrumentId) return state;
      return { ...state, selectedInstrumentId: action.value, page: 1 };

    case 'SET_PAGE_SIZE':
      if (action.value === state.pageSize) return state;
      return { ...state, pageSize: action.value, page: 1 };

    case 'GO_PREV_PAGE': {
      const nextPage = Math.max(1, state.page - 1);
      if (nextPage === state.page) return state;
      return { ...state, page: nextPage };
    }

    case 'GO_NEXT_PAGE': {
      const nextPage = Math.min(state.totalPages, state.page + 1);
      if (nextPage === state.page) return state;
      return { ...state, page: nextPage };
    }

    case 'SET_PAGE': {
      const clamped = Math.max(1, Math.min(state.totalPages, action.value));
      if (clamped === state.page) return state;
      return { ...state, page: clamped };
    }

    case 'CLEAR_FILTERS':
      return {
        ...state,
        searchInput: '',
        debouncedSearch: '',
        selectedType: 'ALL',
        selectedAccountId: 'ALL',
        selectedInstrumentId: 'ALL',
        page: 1,
      };

    case 'FETCH_START':
      return {
        ...state,
        activeRequestId: action.requestId,
        isLoading: true,
        errorMsg: null,
      };

    case 'FETCH_SUCCESS': {
      // Discard stale out-of-order responses
      if (action.requestId !== state.activeRequestId) {
        return state;
      }
      const nextTotal = action.response.total ?? 0;
      const nextTotalPages = Math.max(1, action.response.totalPages ?? 1);
      const nextItems = action.response.items ?? [];
      const clampedPage =
        nextItems.length === 0 && nextTotal > 0 && state.page > nextTotalPages
          ? nextTotalPages
          : state.page;
      return {
        ...state,
        items: nextItems,
        total: nextTotal,
        totalPages: nextTotalPages,
        page: clampedPage,
        isLoading: false,
        hasLoadedOnce: true,
        errorMsg: null,
      };
    }

    case 'FETCH_ERROR':
      // Discard stale out-of-order errors
      if (action.requestId !== state.activeRequestId) {
        return state;
      }
      return {
        ...state,
        items: [],
        isLoading: false,
        hasLoadedOnce: true,
        errorMsg: action.error,
      };

    default:
      return state;
  }
}

export function hasActiveInvestmentTxFilters(state: {
  debouncedSearch: string;
  selectedType: string;
  selectedAccountId: string;
  selectedInstrumentId: string;
}): boolean {
  return (
    state.debouncedSearch.trim().length > 0 ||
    state.selectedType !== 'ALL' ||
    state.selectedAccountId !== 'ALL' ||
    state.selectedInstrumentId !== 'ALL'
  );
}

/**
 * Phase 13 — Sub-Batch 2B.4 — Step 2: Frontend M6-07 Pagination & M6-08 Transaction Type Parity
 *
 * Covers all 15 required frontend scenarios:
 *  1-3.  api.investments.getTransactions query building (page+limit, explicit offset=0, search+all filters, full response contract)
 *  4-8.  Server-side pagination state transitions, page-1 resets on search/filter/pageSize, Prev/Next boundaries, metadata display
 *  9.    Archived investment account "(Archived)" filter label while keeping manual creation active-only
 *  10-11. Canonical 13-type parity with backend VALID_INVESTMENT_TRANSACTION_TYPES, filter dropdown & badge rendering
 *  12-13. Corporate action non-cash unit display (never misleading ₹0.00) vs cash transaction currency amounts in HoldingDetailsModal
 *  14.   Stale out-of-order response/error rejection & no stale row leakage on filter error
 *  15.   Initial loading, filter-updating loading, error/retry, empty ledger, and filtered-empty UI states
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { api } from '../frontend/src/services/api.ts';
import { VALID_INVESTMENT_TRANSACTION_TYPES } from '../backend/src/utils/validation.ts';
import {
  INVESTMENT_TRANSACTION_TYPES,
  INVESTMENT_TRANSACTION_TYPE_META,
  INVESTMENT_TX_PAGE_SIZE_OPTIONS,
  type InvestmentTransactionsViewState,
  createInitialInvestmentTransactionsState,
  investmentTransactionsReducer,
  buildInvestmentTransactionsQuery,
  getInvestmentTransactionTypeMeta,
  formatInvestmentTransactionDisplay,
  formatInvestmentAccountFilterLabel,
} from '../frontend/src/features/investments/utils/investmentTransactionTypes.ts';
import {
  InvestmentTransactionsLedgerContent,
  InvestmentTransactionTypeBadge,
} from '../frontend/src/features/investments/pages/InvestmentTransactionsView.tsx';
import { HoldingTransactionHistoryRow } from '../frontend/src/features/investments/components/HoldingDetailsModal.tsx';
import type {
  InvestmentAccount,
  InvestmentInstrument,
  InvestmentTransaction,
  InvestmentTransactionListResponse,
  InvestmentTransactionType,
} from '../frontend/src/types/index.ts';

const noop = () => {};

function makeSampleTx(overrides: Partial<InvestmentTransaction> = {}): InvestmentTransaction {
  return {
    id: overrides.id ?? 'tx-1',
    userId: 'user-1',
    investmentAccountId: overrides.investmentAccountId ?? 'acc-active',
    instrumentId: overrides.instrumentId ?? 'inst-infy',
    transactionType: overrides.transactionType ?? 'BUY',
    transactionDate: overrides.transactionDate ?? '2026-02-10T10:00:00.000Z',
    quantity: overrides.quantity ?? '10',
    price: overrides.price ?? '1500.00',
    grossAmount: overrides.grossAmount ?? '15000.00',
    fees: overrides.fees ?? '0.00',
    taxes: overrides.taxes ?? '0.00',
    netAmount: overrides.netAmount ?? '15000.00',
    realizedPnl: overrides.realizedPnl ?? null,
    notes: overrides.notes ?? 'Monthly purchase',
    createdAt: '2026-02-10T10:00:00.000Z',
    updatedAt: '2026-02-10T10:00:00.000Z',
    accountName: overrides.accountName ?? 'Zerodha Primary',
    instrumentName: overrides.instrumentName ?? 'Infosys Limited',
    symbol: overrides.symbol ?? 'INFY',
  };
}

const sampleAccounts: InvestmentAccount[] = [
  {
    id: 'acc-active',
    userId: 'user-1',
    name: 'Zerodha Primary',
    platform: 'Zerodha',
    accountType: 'BROKER',
    currency: 'INR',
    isActive: true,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
  },
  {
    id: 'acc-archived',
    userId: 'user-1',
    name: 'Legacy Groww',
    platform: 'Groww',
    accountType: 'BROKER',
    currency: 'INR',
    isActive: false,
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2025-06-01T00:00:00.000Z',
  },
];

const sampleInstruments: InvestmentInstrument[] = [
  {
    id: 'inst-infy',
    userId: 'user-1',
    name: 'Infosys Limited',
    symbol: 'INFY',
    instrumentType: 'STOCK',
    currency: 'INR',
    isActive: true,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
  },
];

describe('Phase 13 — Sub-Batch 2B.4 — Step 2: Frontend M6-07 & M6-08 Verification', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function mockFetchJson(payload: InvestmentTransactionListResponse) {
    const capturedUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      capturedUrls.push(urlStr);
      return new Response(JSON.stringify({ success: true, data: payload }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;
    return capturedUrls;
  }

  // =========================================================================
  // 1 - 3. API Client Integration
  // =========================================================================

  it('1. api.investments.getTransactions sends page and limit and preserves server pagination metadata', async () => {
    const serverPayload: InvestmentTransactionListResponse = {
      items: [makeSampleTx()],
      total: 82,
      limit: 25,
      offset: 25,
      page: 2,
      totalPages: 4,
    };
    const captured = mockFetchJson(serverPayload);

    const res = await api.investments.getTransactions({ page: 2, limit: 25 });
    assert.equal(captured.length, 1);

    const parsed = new URL(captured[0], 'http://localhost');
    assert.equal(parsed.pathname, '/api/investments/transactions');
    assert.equal(parsed.searchParams.get('page'), '2');
    assert.equal(parsed.searchParams.get('limit'), '25');
    assert.equal(parsed.searchParams.has('offset'), false);

    assert.equal(res.total, 82);
    assert.equal(res.limit, 25);
    assert.equal(res.offset, 25);
    assert.equal(res.page, 2);
    assert.equal(res.totalPages, 4);
    assert.equal(res.items.length, 1);
  });

  it('2. api.investments.getTransactions supports backward-compatible explicit offset including offset=0', async () => {
    const captured = mockFetchJson({
      items: [],
      total: 0,
      limit: 50,
      offset: 0,
      page: 1,
      totalPages: 1,
    });

    await api.investments.getTransactions({ limit: 50, offset: 0 });
    await api.investments.getTransactions({ limit: 20, offset: 40 });

    const first = new URL(captured[0], 'http://localhost');
    assert.equal(first.searchParams.get('offset'), '0');
    assert.equal(first.searchParams.get('limit'), '50');
    assert.equal(first.searchParams.has('page'), false);

    const second = new URL(captured[1], 'http://localhost');
    assert.equal(second.searchParams.get('offset'), '40');
    assert.equal(second.searchParams.get('limit'), '20');
  });

  it('3. api.investments.getTransactions sends search and all selected filters together', async () => {
    const captured = mockFetchJson({
      items: [makeSampleTx({ transactionType: 'SPIN_OFF' })],
      total: 1,
      limit: 50,
      offset: 0,
      page: 1,
      totalPages: 1,
    });

    const query = buildInvestmentTransactionsQuery({
      search: '  INFY  ',
      transactionType: 'SPIN_OFF',
      investmentAccountId: 'acc-archived',
      instrumentId: 'inst-infy',
      page: 1,
      limit: 50,
    });
    await api.investments.getTransactions(query);

    const parsed = new URL(captured[0], 'http://localhost');
    assert.equal(parsed.searchParams.get('search'), 'INFY');
    assert.equal(parsed.searchParams.get('transactionType'), 'SPIN_OFF');
    assert.equal(parsed.searchParams.get('investmentAccountId'), 'acc-archived');
    assert.equal(parsed.searchParams.get('instrumentId'), 'inst-infy');
    assert.equal(parsed.searchParams.get('page'), '1');
    assert.equal(parsed.searchParams.get('limit'), '50');
  });

  // =========================================================================
  // 4 - 8. Pagination, Search, Filter Resets & Metadata Display
  // =========================================================================

  it('4. resets page to 1 when debounced search changes', () => {
    let state = createInitialInvestmentTransactionsState();
    state = { ...state, page: 3, totalPages: 5, total: 120, isLoading: false, hasLoadedOnce: true };

    state = investmentTransactionsReducer(state, { type: 'SET_SEARCH_INPUT', value: 'TCS' });
    assert.equal(state.searchInput, 'TCS');
    assert.equal(state.page, 3); // Not yet debounced

    state = investmentTransactionsReducer(state, { type: 'APPLY_DEBOUNCED_SEARCH', value: 'TCS' });
    assert.equal(state.debouncedSearch, 'TCS');
    assert.equal(state.page, 1);
  });

  it('5. resets page to 1 whenever type, account, or instrument filters change', () => {
    const base = {
      ...createInitialInvestmentTransactionsState(),
      page: 4,
      totalPages: 6,
      total: 150,
      isLoading: false,
      hasLoadedOnce: true,
    };

    const afterType = investmentTransactionsReducer(base, {
      type: 'SET_TYPE_FILTER',
      value: 'MERGER',
    });
    assert.equal(afterType.selectedType, 'MERGER');
    assert.equal(afterType.page, 1);

    const afterAccount = investmentTransactionsReducer(base, {
      type: 'SET_ACCOUNT_FILTER',
      value: 'acc-archived',
    });
    assert.equal(afterAccount.selectedAccountId, 'acc-archived');
    assert.equal(afterAccount.page, 1);

    const afterInstrument = investmentTransactionsReducer(base, {
      type: 'SET_INSTRUMENT_FILTER',
      value: 'inst-infy',
    });
    assert.equal(afterInstrument.selectedInstrumentId, 'inst-infy');
    assert.equal(afterInstrument.page, 1);
  });

  it('6. supports page size options 25, 50, 100 and resets page to 1 when page size changes', () => {
    assert.deepEqual([...INVESTMENT_TX_PAGE_SIZE_OPTIONS], [25, 50, 100]);

    let state: InvestmentTransactionsViewState = {
      ...createInitialInvestmentTransactionsState(),
      page: 3,
      pageSize: 25,
      total: 120,
      totalPages: 5,
      items: [makeSampleTx()],
      isLoading: false,
      hasLoadedOnce: true,
    };

    const html = renderToStaticMarkup(
      React.createElement(InvestmentTransactionsLedgerContent, {
        state,
        accounts: sampleAccounts,
        instruments: sampleInstruments,
        onSearchInputChange: noop,
        onTypeFilterChange: noop,
        onAccountFilterChange: noop,
        onInstrumentFilterChange: noop,
        onPageSizeChange: noop,
        onPrevPage: noop,
        onNextPage: noop,
        onClearFilters: noop,
        onRetry: noop,
        onOpenRecordModal: noop,
        onRequestReverse: noop,
      })
    );
    assert.ok(html.includes('25 / page'));
    assert.ok(html.includes('50 / page'));
    assert.ok(html.includes('100 / page'));

    state = investmentTransactionsReducer(state, { type: 'SET_PAGE_SIZE', value: 50 });
    assert.equal(state.pageSize, 50);
    assert.equal(state.page, 1);

    state = investmentTransactionsReducer(state, { type: 'SET_PAGE_SIZE', value: 100 });
    assert.equal(state.pageSize, 100);
    assert.equal(state.page, 1);
  });

  it('7. enforces Previous/Next boundary behavior at first and last pages', () => {
    const extractButtonTag = (markup: string, label: 'Previous' | 'Next'): string => {
      const buttons = markup.match(/<button\b[\s\S]*?<\/button>/g) || [];
      const found = buttons.find((btn) => btn.includes(`>${label}</span>`));
      assert.ok(found, `Expected to find ${label} button in rendered markup`);
      return found;
    };

    const baseState: InvestmentTransactionsViewState = {
      ...createInitialInvestmentTransactionsState(),
      items: [makeSampleTx()],
      total: 75,
      totalPages: 3,
      pageSize: 25,
      isLoading: false,
      hasLoadedOnce: true,
    };

    // First page boundary
    const firstPageState = { ...baseState, page: 1 };
    assert.equal(investmentTransactionsReducer(firstPageState, { type: 'GO_PREV_PAGE' }).page, 1);
    assert.equal(investmentTransactionsReducer(firstPageState, { type: 'GO_NEXT_PAGE' }).page, 2);

    const firstHtml = renderToStaticMarkup(
      React.createElement(InvestmentTransactionsLedgerContent, {
        state: firstPageState,
        accounts: sampleAccounts,
        instruments: sampleInstruments,
        onSearchInputChange: noop,
        onTypeFilterChange: noop,
        onAccountFilterChange: noop,
        onInstrumentFilterChange: noop,
        onPageSizeChange: noop,
        onPrevPage: noop,
        onNextPage: noop,
        onClearFilters: noop,
        onRetry: noop,
        onOpenRecordModal: noop,
        onRequestReverse: noop,
      })
    );
    assert.ok(extractButtonTag(firstHtml, 'Previous').includes('disabled=""'));
    assert.ok(!extractButtonTag(firstHtml, 'Next').includes('disabled=""'));

    // Last page boundary
    const lastPageState = { ...baseState, page: 3 };
    assert.equal(investmentTransactionsReducer(lastPageState, { type: 'GO_NEXT_PAGE' }).page, 3);
    assert.equal(investmentTransactionsReducer(lastPageState, { type: 'GO_PREV_PAGE' }).page, 2);

    const lastHtml = renderToStaticMarkup(
      React.createElement(InvestmentTransactionsLedgerContent, {
        state: lastPageState,
        accounts: sampleAccounts,
        instruments: sampleInstruments,
        onSearchInputChange: noop,
        onTypeFilterChange: noop,
        onAccountFilterChange: noop,
        onInstrumentFilterChange: noop,
        onPageSizeChange: noop,
        onPrevPage: noop,
        onNextPage: noop,
        onClearFilters: noop,
        onRetry: noop,
        onOpenRecordModal: noop,
        onRequestReverse: noop,
      })
    );
    assert.ok(extractButtonTag(lastHtml, 'Next').includes('disabled=""'));
    assert.ok(!extractButtonTag(lastHtml, 'Previous').includes('disabled=""'));
  });

  it('8. displays total record range and current/total page metadata accurately', () => {
    const state = {
      ...createInitialInvestmentTransactionsState(),
      items: [makeSampleTx()],
      page: 2,
      pageSize: 25 as const,
      total: 120,
      totalPages: 5,
      isLoading: false,
      hasLoadedOnce: true,
    };

    const html = renderToStaticMarkup(
      React.createElement(InvestmentTransactionsLedgerContent, {
        state,
        accounts: sampleAccounts,
        instruments: sampleInstruments,
        onSearchInputChange: noop,
        onTypeFilterChange: noop,
        onAccountFilterChange: noop,
        onInstrumentFilterChange: noop,
        onPageSizeChange: noop,
        onPrevPage: noop,
        onNextPage: noop,
        onClearFilters: noop,
        onRetry: noop,
        onOpenRecordModal: noop,
        onRequestReverse: noop,
      })
    );

    assert.ok(html.includes('Showing 26 to 50 of 120 transactions'));
    assert.ok(html.includes('Page 2 of 5'));
  });

  // =========================================================================
  // 9. Archived Account Filter Label
  // =========================================================================

  it('9. renders archived investment accounts with "(Archived)" label in filter dropdown', () => {
    assert.equal(formatInvestmentAccountFilterLabel(sampleAccounts[0]), 'Zerodha Primary');
    assert.equal(formatInvestmentAccountFilterLabel(sampleAccounts[1]), 'Legacy Groww (Archived)');

    const state = {
      ...createInitialInvestmentTransactionsState(),
      items: [makeSampleTx()],
      total: 1,
      totalPages: 1,
      isLoading: false,
      hasLoadedOnce: true,
    };

    const html = renderToStaticMarkup(
      React.createElement(InvestmentTransactionsLedgerContent, {
        state,
        accounts: sampleAccounts,
        instruments: sampleInstruments,
        onSearchInputChange: noop,
        onTypeFilterChange: noop,
        onAccountFilterChange: noop,
        onInstrumentFilterChange: noop,
        onPageSizeChange: noop,
        onPrevPage: noop,
        onNextPage: noop,
        onClearFilters: noop,
        onRetry: noop,
        onOpenRecordModal: noop,
        onRequestReverse: noop,
      })
    );

    assert.ok(html.includes('Legacy Groww (Archived)'));
    assert.ok(html.includes('Zerodha Primary'));
    assert.ok(!html.includes('Zerodha Primary (Archived)'));
  });

  // =========================================================================
  // 10 - 11. Canonical 13-Type Metadata & Filter Rendering
  // =========================================================================

  it('10. defines human-readable labels and badge metadata for all 13 canonical backend transaction types', () => {
    assert.equal(INVESTMENT_TRANSACTION_TYPES.length, 13);
    assert.deepEqual(
      [...INVESTMENT_TRANSACTION_TYPES],
      [...VALID_INVESTMENT_TRANSACTION_TYPES]
    );

    for (const type of VALID_INVESTMENT_TRANSACTION_TYPES) {
      const meta = INVESTMENT_TRANSACTION_TYPE_META[type];
      assert.ok(meta, `Missing metadata for ${type}`);
      assert.equal(meta.type, type);
      assert.ok(meta.label.trim().length > 0, `Empty label for ${type}`);
      assert.ok(meta.badgeVariant.trim().length > 0, `Empty badgeVariant for ${type}`);
      assert.deepEqual(getInvestmentTransactionTypeMeta(type.toLowerCase()), meta);
    }
  });

  it('11. renders all 13 transaction types in the history filter dropdown and badge renderer', () => {
    const state = {
      ...createInitialInvestmentTransactionsState(),
      items: [makeSampleTx()],
      total: 1,
      totalPages: 1,
      isLoading: false,
      hasLoadedOnce: true,
    };

    const html = renderToStaticMarkup(
      React.createElement(InvestmentTransactionsLedgerContent, {
        state,
        accounts: sampleAccounts,
        instruments: sampleInstruments,
        onSearchInputChange: noop,
        onTypeFilterChange: noop,
        onAccountFilterChange: noop,
        onInstrumentFilterChange: noop,
        onPageSizeChange: noop,
        onPrevPage: noop,
        onNextPage: noop,
        onClearFilters: noop,
        onRetry: noop,
        onOpenRecordModal: noop,
        onRequestReverse: noop,
      })
    );

    for (const type of INVESTMENT_TRANSACTION_TYPES) {
      const label = INVESTMENT_TRANSACTION_TYPE_META[type].label;
      assert.ok(
        html.includes(`value="${type}"`) && html.includes(`>${label}</option>`),
        `Filter dropdown must render option ${type} -> ${label}`
      );

      const badgeHtml = renderToStaticMarkup(
        React.createElement(InvestmentTransactionTypeBadge, { type })
      );
      assert.ok(badgeHtml.includes(label), `Badge must display human-readable label "${label}"`);
    }
  });

  // =========================================================================
  // 12 - 13. Corporate Action Unit Display vs Cash Display in HoldingDetailsModal
  // =========================================================================

  it('12. renders unit changes instead of misleading ₹0.00 for non-cash corporate actions and handles zero/missing units safely', () => {
    const nonCashTypes: InvestmentTransactionType[] = [
      'BONUS',
      'SPLIT',
      'RIGHTS_ISSUE',
      'MERGER',
      'DEMERGER',
      'SPIN_OFF',
    ];

    for (const type of nonCashTypes) {
      const tx = makeSampleTx({
        id: `ca-${type}`,
        transactionType: type,
        quantity: '25.00000000',
        price: '0.00',
        grossAmount: '0.00',
        netAmount: '0.00',
      });

      const display = formatInvestmentTransactionDisplay(tx, 'INR');
      assert.equal(display.isUnitDisplay, true);
      assert.equal(display.primaryText, '+25 units');
      assert.ok(display.secondaryText && display.secondaryText.length > 0);

      const rowHtml = renderToStaticMarkup(
        React.createElement(HoldingTransactionHistoryRow, { tx, currency: 'INR' })
      );
      assert.ok(rowHtml.includes('+25 units'), `${type} row should display +25 units`);
      assert.ok(
        rowHtml.includes(INVESTMENT_TRANSACTION_TYPE_META[type].label),
        `${type} row should display canonical label`
      );
      assert.ok(!rowHtml.includes('₹0.00'), `${type} row must not misleadingly display ₹0.00`);
    }

    // Zero or missing unit safety fallback
    const zeroUnitBonus = makeSampleTx({
      id: 'ca-zero-units',
      transactionType: 'BONUS',
      quantity: '0',
      price: '0',
      netAmount: '0.00',
    });
    const zeroHtml = renderToStaticMarkup(
      React.createElement(HoldingTransactionHistoryRow, { tx: zeroUnitBonus, currency: 'INR' })
    );
    assert.ok(!zeroHtml.includes('₹0.00'));
    assert.ok(zeroHtml.includes('Bonus units'));
  });

  it('13. preserves actual cash currency amounts for cash-based transactions', () => {
    const cashCases: Array<{ type: InvestmentTransactionType; netAmount: string; expectedText: string }> = [
      { type: 'BUY', netAmount: '25000.00', expectedText: '₹25,000.00' },
      { type: 'SELL', netAmount: '18500.50', expectedText: '₹18,500.50' },
      { type: 'DIVIDEND', netAmount: '1250.00', expectedText: '₹1,250.00' },
      { type: 'INTEREST', netAmount: '640.00', expectedText: '₹640.00' },
      { type: 'FEE', netAmount: '118.00', expectedText: '₹118.00' },
      { type: 'RIGHTS_SUBSCRIPTION', netAmount: '12000.00', expectedText: '₹12,000.00' },
      { type: 'OTHER', netAmount: '500.00', expectedText: '₹500.00' },
    ];

    for (const c of cashCases) {
      const tx = makeSampleTx({
        id: `cash-${c.type}`,
        transactionType: c.type,
        quantity: c.type === 'BUY' || c.type === 'SELL' || c.type === 'RIGHTS_SUBSCRIPTION' ? '10' : '0',
        price: '1000.00',
        netAmount: c.netAmount,
      });
      const rowHtml = renderToStaticMarkup(
        React.createElement(HoldingTransactionHistoryRow, { tx, currency: 'INR' })
      );
      assert.ok(rowHtml.includes(c.expectedText), `${c.type} row must display ${c.expectedText}`);
    }
  });

  // =========================================================================
  // 14. Stale Out-of-Order Response Protection
  // =========================================================================

  it('14. discards stale responses and errors so older requests never overwrite newer filter/search results', () => {
    let state = createInitialInvestmentTransactionsState();

    // Request 1 starts (e.g. search = "INFY")
    state = investmentTransactionsReducer(state, { type: 'FETCH_START', requestId: 1 });
    // User quickly changes filter -> Request 2 starts (e.g. search = "TCS")
    state = investmentTransactionsReducer(state, { type: 'FETCH_START', requestId: 2 });

    // Request 2 resolves first with TCS results
    const newerTx = makeSampleTx({ id: 'tx-tcs', instrumentName: 'Tata Consultancy Services', symbol: 'TCS' });
    state = investmentTransactionsReducer(state, {
      type: 'FETCH_SUCCESS',
      requestId: 2,
      response: { items: [newerTx], total: 1, limit: 25, offset: 0, page: 1, totalPages: 1 },
    });
    assert.equal(state.items.length, 1);
    assert.equal(state.items[0].id, 'tx-tcs');
    assert.equal(state.isLoading, false);

    // Stale Request 1 resolves late with INFY results -> MUST BE IGNORED
    const staleTx = makeSampleTx({ id: 'tx-infy-stale', instrumentName: 'Infosys Limited', symbol: 'INFY' });
    state = investmentTransactionsReducer(state, {
      type: 'FETCH_SUCCESS',
      requestId: 1,
      response: { items: [staleTx], total: 10, limit: 25, offset: 0, page: 1, totalPages: 1 },
    });
    assert.equal(state.items.length, 1);
    assert.equal(state.items[0].id, 'tx-tcs');
    assert.equal(state.total, 1);

    // Stale Request 1 error arriving late -> MUST BE IGNORED
    state = investmentTransactionsReducer(state, {
      type: 'FETCH_ERROR',
      requestId: 1,
      error: 'Stale network error',
    });
    assert.equal(state.errorMsg, null);
    assert.equal(state.items[0].id, 'tx-tcs');

    // Active Request 3 fails -> clears old rows so previous filter results are never shown as matching
    state = investmentTransactionsReducer(state, { type: 'FETCH_START', requestId: 3 });
    state = investmentTransactionsReducer(state, {
      type: 'FETCH_ERROR',
      requestId: 3,
      error: 'Server temporarily unavailable',
    });
    assert.equal(state.errorMsg, 'Server temporarily unavailable');
    assert.deepEqual(state.items, []);

    // Out-of-range page clamp safety when totalPages shrinks after deletion
    state = { ...state, page: 3, totalPages: 3 };
    state = investmentTransactionsReducer(state, { type: 'FETCH_START', requestId: 4 });
    state = investmentTransactionsReducer(state, {
      type: 'FETCH_SUCCESS',
      requestId: 4,
      response: { items: [], total: 25, limit: 25, offset: 50, page: 3, totalPages: 1 },
    });
    assert.equal(state.page, 1);
  });

  // =========================================================================
  // 15. Loading, Error & Empty States
  // =========================================================================

  it('15. renders initial loading, filter-updating loading, error retry, empty ledger, and filtered-empty states cleanly', () => {
    const baseProps = {
      accounts: sampleAccounts,
      instruments: sampleInstruments,
      onSearchInputChange: noop,
      onTypeFilterChange: noop,
      onAccountFilterChange: noop,
      onInstrumentFilterChange: noop,
      onPageSizeChange: noop,
      onPrevPage: noop,
      onNextPage: noop,
      onClearFilters: noop,
      onRetry: noop,
      onOpenRecordModal: noop,
      onRequestReverse: noop,
    };

    // Initial loading
    const initialLoadingHtml = renderToStaticMarkup(
      React.createElement(InvestmentTransactionsLedgerContent, {
        ...baseProps,
        state: createInitialInvestmentTransactionsState(),
      })
    );
    assert.ok(initialLoadingHtml.includes('Loading investment trade ledger...'));

    // Updating state while filtering (does not show stale previous rows)
    const updatingHtml = renderToStaticMarkup(
      React.createElement(InvestmentTransactionsLedgerContent, {
        ...baseProps,
        state: {
          ...createInitialInvestmentTransactionsState(),
          hasLoadedOnce: true,
          isLoading: true,
          items: [makeSampleTx({ instrumentName: 'Stale Row Should Hide' })],
          selectedType: 'MERGER',
        },
      })
    );
    assert.ok(updatingHtml.includes('Updating investment transactions...'));
    assert.ok(!updatingHtml.includes('Stale Row Should Hide'));

    // Error state with Retry
    const errorHtml = renderToStaticMarkup(
      React.createElement(InvestmentTransactionsLedgerContent, {
        ...baseProps,
        state: {
          ...createInitialInvestmentTransactionsState(),
          hasLoadedOnce: true,
          isLoading: false,
          errorMsg: 'Backend timeout',
          selectedType: 'BUY',
        },
      })
    );
    assert.ok(errorHtml.includes('Error loading transactions'));
    assert.ok(errorHtml.includes('Backend timeout'));
    assert.ok(errorHtml.includes('Try Again'));

    // Truly empty ledger
    const emptyLedgerHtml = renderToStaticMarkup(
      React.createElement(InvestmentTransactionsLedgerContent, {
        ...baseProps,
        state: {
          ...createInitialInvestmentTransactionsState(),
          hasLoadedOnce: true,
          isLoading: false,
          total: 0,
          items: [],
        },
      })
    );
    assert.ok(emptyLedgerHtml.includes('No investment transactions yet'));

    // Filtered empty state
    const filteredEmptyHtml = renderToStaticMarkup(
      React.createElement(InvestmentTransactionsLedgerContent, {
        ...baseProps,
        state: {
          ...createInitialInvestmentTransactionsState(),
          hasLoadedOnce: true,
          isLoading: false,
          debouncedSearch: 'NONEXISTENT',
          searchInput: 'NONEXISTENT',
          total: 0,
          items: [],
        },
      })
    );
    assert.ok(filteredEmptyHtml.includes('No transactions match your search'));
    assert.ok(filteredEmptyHtml.includes('Reset Filters'));
  });
});

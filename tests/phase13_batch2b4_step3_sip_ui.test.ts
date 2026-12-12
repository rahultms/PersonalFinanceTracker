import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ToastProvider } from '../frontend/src/components/common/Toast.tsx';
import {
  SIPManagementContent,
  SIPManagementView,
  type SIPManagementContentProps,
} from '../frontend/src/features/investments/pages/SIPManagementView.tsx';
import {
  getSipStatusBadgeMeta,
  getSipAllowedActions,
  getIndiaTodayDateParts,
  buildSipModalEntityOptions,
  formatExecuteAllSummary,
  createInitialSipManagementState,
  sipManagementReducer,
  type SIPManagementState,
} from '../frontend/src/features/investments/utils/sipUiUtils.ts';
import { api, ApiRequestError } from '../frontend/src/services/api.ts';
import type { SIPPlan, SIPExecution } from '../frontend/src/types/index.ts';

function makeSip(overrides: Partial<SIPPlan> = {}): SIPPlan {
  return {
    id: 'sip-1',
    userId: 'user-1',
    investmentAccountId: 'inv-acc-1',
    instrumentId: 'inst-1',
    sourceAccountId: 'bank-1',
    amount: '5000.00',
    frequency: 'MONTHLY',
    dayOfMonth: 10,
    startDate: '2026-01-10T00:00:00.000Z',
    endDate: null,
    nextDueDate: '2026-05-10T00:00:00.000Z',
    status: 'ACTIVE',
    notes: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    instrumentName: 'Parag Parikh Flexi Cap',
    symbol: 'PPFAS',
    instrumentType: 'MUTUAL_FUND',
    accountName: 'Zerodha Coin',
    sourceAccountName: 'HDFC Savings',
    ...overrides,
  };
}

function makeExecution(overrides: Partial<SIPExecution> = {}): SIPExecution {
  return {
    id: 'exec-1',
    sipPlanId: 'sip-1',
    userId: 'user-1',
    investmentTransactionId: 'tx-1',
    executionDate: '2026-04-10T00:00:00.000Z',
    dueDate: '2026-04-10T00:00:00.000Z',
    amount: '5000.00',
    quantity: '62.5000',
    price: '80.00',
    status: 'EXECUTED',
    failureReason: null,
    createdAt: '2026-04-10T00:00:00.000Z',
    instrumentName: 'Parag Parikh Flexi Cap',
    symbol: 'PPFAS',
    ...overrides,
  };
}

function makeLoadedState(overrides: Partial<SIPManagementState> = {}): SIPManagementState {
  return {
    sips: [],
    dueSips: [],
    executions: [],
    executionsTotal: 0,
    isLoading: false,
    isRefreshing: false,
    hasLoadedOnce: true,
    errorMsg: null,
    activeRequestId: 1,
    ...overrides,
  };
}

function makeContentProps(
  overrides: Partial<SIPManagementContentProps> = {}
): SIPManagementContentProps {
  const noop = () => {};
  return {
    state: makeLoadedState(),
    activeTab: 'sips',
    statusFilter: 'ALL',
    isExecutingId: null,
    updatingStatusId: null,
    cancellingSipId: null,
    isExecutingAll: false,
    sipToCancel: null,
    onRefresh: noop,
    onRetry: noop,
    onOpenCreateModal: noop,
    onOpenEditModal: noop,
    onChangeTab: noop,
    onChangeStatusFilter: noop,
    onToggleStatus: noop,
    onRequestCancel: noop,
    onCloseCancelModal: noop,
    onConfirmCancel: noop,
    onExecuteSIP: noop,
    onExecuteAllDue: noop,
    ...overrides,
  };
}

function renderContent(overrides: Partial<SIPManagementContentProps> = {}): string {
  return renderToStaticMarkup(
    React.createElement(
      ToastProvider,
      null,
      React.createElement(SIPManagementContent, makeContentProps(overrides))
    )
  );
}

function findButtonsByText(html: string, substring: string): string[] {
  const matches = html.match(/<button\b[\s\S]*?<\/button>/g) || [];
  return matches.filter((btn) => btn.includes(substring));
}

describe('Phase 13 Sub-Batch 2B.4 Step 3 — SIP UI Consistency (M6-09)', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  // 1. Cancel action visibility for eligible statuses
  it('1. Shows Cancel action for ACTIVE and PAUSED SIPs and hides it for COMPLETED and CANCELLED SIPs', () => {
    assert.strictEqual(getSipAllowedActions('ACTIVE', false).canCancel, true);
    assert.strictEqual(getSipAllowedActions('ACTIVE', true).canCancel, true);
    assert.strictEqual(getSipAllowedActions('PAUSED', false).canCancel, true);
    assert.strictEqual(getSipAllowedActions('COMPLETED', false).canCancel, false);
    assert.strictEqual(getSipAllowedActions('CANCELLED', false).canCancel, false);

    const activeSip = makeSip({ id: 'sip-act', status: 'ACTIVE', instrumentName: 'Active Nifty Fund' });
    const pausedSip = makeSip({ id: 'sip-pau', status: 'PAUSED', instrumentName: 'Paused Midcap Fund' });
    const completedSip = makeSip({ id: 'sip-cmp', status: 'COMPLETED', instrumentName: 'Completed Debt Fund' });
    const cancelledSip = makeSip({ id: 'sip-cnc', status: 'CANCELLED', instrumentName: 'Cancelled Gold Fund' });

    const html = renderContent({
      state: makeLoadedState({ sips: [activeSip, pausedSip, completedSip, cancelledSip] }),
    });

    assert.ok(html.includes('aria-label="Cancel SIP for Active Nifty Fund"'));
    assert.ok(html.includes('aria-label="Cancel SIP for Paused Midcap Fund"'));
    assert.ok(!html.includes('aria-label="Cancel SIP for Completed Debt Fund"'));
    assert.ok(!html.includes('aria-label="Cancel SIP for Cancelled Gold Fund"'));
  });

  // 2. Cancel confirmation flow + backend CANCELLED status API call
  it('2. Cancel confirmation modal warns of permanent terminal cancellation and setSIPStatus sends CANCELLED', async () => {
    const sip = makeSip({ id: 'sip-cancel-1', instrumentName: 'Axis Bluechip Fund', status: 'ACTIVE' });
    const html = renderContent({
      state: makeLoadedState({ sips: [sip] }),
      sipToCancel: sip,
    });

    assert.ok(html.includes('Cancel SIP Plan?'));
    assert.ok(html.includes('Axis Bluechip Fund'));
    assert.ok(html.includes('permanent terminal action'));
    assert.ok(html.includes('Cancel SIP'));
    assert.ok(html.includes('Keep Plan'));

    // Verify API client call to PATCH /api/investments/sips/:id/status with { status: 'CANCELLED' }
    const capturedCalls: Array<{ url: string; method: string; body?: string }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method || 'GET';
      capturedCalls.push({ url, method, body: typeof init?.body === 'string' ? init.body : undefined });

      if (url.includes('/api/auth/csrf')) {
        return new Response(
          JSON.stringify({ success: true, csrfToken: 'csrf-step3-test', scope: 'authenticated' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ success: true, data: { success: true, id: 'sip-cancel-1', status: 'CANCELLED' } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const result = await api.investments.setSIPStatus('sip-cancel-1', 'CANCELLED');
    assert.strictEqual(result.status, 'CANCELLED');

    const patchCall = capturedCalls.find((c) => c.url.includes('/api/investments/sips/sip-cancel-1/status'));
    assert.ok(patchCall, 'Expected PATCH call to /api/investments/sips/:id/status');
    assert.strictEqual(patchCall.method, 'PATCH');
    assert.deepStrictEqual(JSON.parse(patchCall.body || '{}'), { status: 'CANCELLED' });
  });

  // 3. Cancel duplicate-submission prevention
  it('3. Disables cancel confirmation and SIP card actions while cancellation is in progress', () => {
    const sip = makeSip({ id: 'sip-cancelling', instrumentName: 'UTI Nifty 50', status: 'ACTIVE' });
    const html = renderContent({
      state: makeLoadedState({ sips: [sip], dueSips: [sip] }),
      sipToCancel: sip,
      cancellingSipId: sip.id,
    });

    const cancelButtons = findButtonsByText(html, 'aria-label="Cancel SIP for UTI Nifty 50"');
    assert.strictEqual(cancelButtons.length, 1);
    assert.ok(cancelButtons[0].includes('disabled=""'), 'Card cancel button must be disabled while cancelling');

    const pauseButtons = findButtonsByText(html, 'aria-label="Pause SIP for UTI Nifty 50"');
    assert.strictEqual(pauseButtons.length, 1);
    assert.ok(pauseButtons[0].includes('disabled=""'), 'Card pause button must be disabled while cancelling');

    const editButtons = findButtonsByText(html, '>Edit</button>');
    assert.strictEqual(editButtons.length, 1);
    assert.ok(editButtons[0].includes('disabled=""'), 'Card edit button must be disabled while cancelling');

    const confirmModalButtons = findButtonsByText(html, '>Cancel SIP<');
    assert.strictEqual(confirmModalButtons.length, 1, 'Confirmation modal confirm button should render');
    assert.ok(
      confirmModalButtons[0].includes('disabled=""'),
      'Confirmation modal confirm button must be disabled while cancelling'
    );

    const keepPlanButtons = findButtonsByText(html, '>Keep Plan<');
    assert.strictEqual(keepPlanButtons.length, 1);
    assert.ok(
      keepPlanButtons[0].includes('disabled=""'),
      'Confirmation modal cancel button must be disabled while cancelling'
    );
  });

  // 4. COMPLETED terminal action restrictions
  it('4. COMPLETED SIP renders zero mutation actions (no Edit, Pause, Resume, Cancel, Execute)', () => {
    const actions = getSipAllowedActions('COMPLETED', true);
    assert.deepStrictEqual(actions, {
      canPause: false,
      canResume: false,
      canCancel: false,
      canEdit: false,
      canExecute: false,
      isTerminal: true,
    });

    const completedSip = makeSip({
      id: 'sip-completed',
      status: 'COMPLETED',
      instrumentName: 'Completed ELSS Fund',
    });

    const html = renderContent({
      state: makeLoadedState({ sips: [completedSip], dueSips: [] }),
    });

    assert.ok(html.includes('Plan completed — no further actions'));
    assert.ok(!html.includes('aria-label="Pause SIP for Completed ELSS Fund"'));
    assert.ok(!html.includes('aria-label="Resume SIP for Completed ELSS Fund"'));
    assert.ok(!html.includes('aria-label="Cancel SIP for Completed ELSS Fund"'));
    assert.strictEqual(findButtonsByText(html, '>Edit</button>').length, 0);
    assert.strictEqual(findButtonsByText(html, 'Execute Due').length, 0);
  });

  // 5. CANCELLED terminal action restrictions
  it('5. CANCELLED SIP renders zero mutation actions (no Edit, Pause, Resume, Cancel, Execute)', () => {
    const actions = getSipAllowedActions('CANCELLED', true);
    assert.deepStrictEqual(actions, {
      canPause: false,
      canResume: false,
      canCancel: false,
      canEdit: false,
      canExecute: false,
      isTerminal: true,
    });

    const cancelledSip = makeSip({
      id: 'sip-cancelled',
      status: 'CANCELLED',
      instrumentName: 'Cancelled Small Cap Fund',
    });

    const html = renderContent({
      state: makeLoadedState({ sips: [cancelledSip], dueSips: [] }),
    });

    assert.ok(html.includes('Plan cancelled — terminal state'));
    assert.ok(!html.includes('aria-label="Pause SIP for Cancelled Small Cap Fund"'));
    assert.ok(!html.includes('aria-label="Resume SIP for Cancelled Small Cap Fund"'));
    assert.ok(!html.includes('aria-label="Cancel SIP for Cancelled Small Cap Fund"'));
    assert.strictEqual(findButtonsByText(html, '>Edit</button>').length, 0);
    assert.strictEqual(findButtonsByText(html, 'Execute Due').length, 0);
  });

  // 6. Correct status badge presentation
  it('6. Renders distinct status badges with COMPLETED styled as success (never danger) and CANCELLED as danger', () => {
    assert.deepStrictEqual(getSipStatusBadgeMeta('ACTIVE', false), { variant: 'success', label: 'ACTIVE' });
    assert.deepStrictEqual(getSipStatusBadgeMeta('ACTIVE', true), { variant: 'warning', label: 'DUE NOW' });
    assert.deepStrictEqual(getSipStatusBadgeMeta('PAUSED', false), { variant: 'secondary', label: 'PAUSED' });
    assert.deepStrictEqual(getSipStatusBadgeMeta('COMPLETED', false), { variant: 'success', label: 'COMPLETED' });
    assert.deepStrictEqual(getSipStatusBadgeMeta('CANCELLED', false), { variant: 'danger', label: 'CANCELLED' });

    const completedSip = makeSip({ id: 'sip-b1', status: 'COMPLETED', instrumentName: 'Badge Completed' });
    const cancelledSip = makeSip({ id: 'sip-b2', status: 'CANCELLED', instrumentName: 'Badge Cancelled' });
    const pausedSip = makeSip({ id: 'sip-b3', status: 'PAUSED', instrumentName: 'Badge Paused' });

    const htmlCompleted = renderContent({ state: makeLoadedState({ sips: [completedSip] }) });
    const completedBadgeMatch = htmlCompleted.match(/<span[^>]*>COMPLETED<\/span>/);
    assert.ok(completedBadgeMatch, 'Expected COMPLETED badge span');
    assert.ok(completedBadgeMatch[0].includes('emerald'), 'COMPLETED badge must use success/emerald styling');
    assert.ok(!completedBadgeMatch[0].includes('rose'), 'COMPLETED badge must NOT use danger/rose styling');

    const htmlCancelled = renderContent({ state: makeLoadedState({ sips: [cancelledSip] }) });
    const cancelledBadgeMatch = htmlCancelled.match(/<span[^>]*>CANCELLED<\/span>/);
    assert.ok(cancelledBadgeMatch, 'Expected CANCELLED badge span');
    assert.ok(cancelledBadgeMatch[0].includes('rose'), 'CANCELLED badge must use danger/rose styling');

    const htmlPaused = renderContent({ state: makeLoadedState({ sips: [pausedSip] }) });
    const pausedBadgeMatch = htmlPaused.match(/<span[^>]*>PAUSED<\/span>/);
    assert.ok(pausedBadgeMatch, 'Expected PAUSED badge span');
    assert.ok(!pausedBadgeMatch[0].includes('rose'), 'PAUSED badge must use neutral secondary styling');
  });

  // 7. Execute Now hidden for non-due ACTIVE SIPs
  it('7. Hides Execute action for ACTIVE SIPs that are not in backend dueSips', () => {
    const nonDueSip = makeSip({
      id: 'sip-not-due',
      status: 'ACTIVE',
      nextDueDate: '2026-06-15T00:00:00.000Z',
      instrumentName: 'Future Scheduled Fund',
    });

    const html = renderContent({
      state: makeLoadedState({ sips: [nonDueSip], dueSips: [] }),
    });

    assert.strictEqual(findButtonsByText(html, 'Execute Due').length, 0);
    assert.strictEqual(findButtonsByText(html, 'Execute Now').length, 0);
    assert.ok(html.includes('>ACTIVE<'), 'Non-due ACTIVE SIP should display ACTIVE badge');
  });

  // 8. Execute Due available for eligible due ACTIVE SIPs
  it('8. Shows Execute Due button and DUE NOW badge for ACTIVE SIPs returned in backend dueSips', () => {
    const dueSip = makeSip({
      id: 'sip-due-1',
      status: 'ACTIVE',
      nextDueDate: '2026-04-01T00:00:00.000Z',
      instrumentName: 'Due Nifty Index Fund',
    });

    const html = renderContent({
      state: makeLoadedState({ sips: [dueSip], dueSips: [dueSip] }),
    });

    assert.ok(html.includes('>DUE NOW<'), 'Due ACTIVE SIP should display DUE NOW badge');
    const executeButtons = findButtonsByText(html, 'Execute Due');
    assert.strictEqual(executeButtons.length, 1);
    assert.ok(!executeButtons[0].includes('disabled=""'), 'Execute Due button should be enabled when idle');
  });

  // 9. Cross-action duplicate/race prevention
  it('9. Disables Pause/Resume/Edit/Cancel/Execute and Execute All while any conflicting action is in flight', () => {
    const dueSip = makeSip({ id: 'sip-busy-1', status: 'ACTIVE', instrumentName: 'Busy Active Fund' });
    const pausedSip = makeSip({ id: 'sip-busy-2', status: 'PAUSED', instrumentName: 'Busy Paused Fund' });

    // Case A: SIP-1 is executing -> SIP-1's Pause, Edit, Cancel, Execute Due AND Execute All Due are disabled
    const htmlExecuting = renderContent({
      state: makeLoadedState({ sips: [dueSip, pausedSip], dueSips: [dueSip] }),
      isExecutingId: dueSip.id,
    });

    assert.ok(
      findButtonsByText(htmlExecuting, 'aria-label="Pause SIP for Busy Active Fund"')[0].includes('disabled=""')
    );
    assert.ok(
      findButtonsByText(htmlExecuting, 'aria-label="Cancel SIP for Busy Active Fund"')[0].includes('disabled=""')
    );
    assert.ok(
      findButtonsByText(htmlExecuting, 'Executing...')[0].includes('disabled=""')
    );
    assert.ok(
      findButtonsByText(htmlExecuting, 'Execute All Due (1)')[0].includes('disabled=""')
    );

    // Case B: Pause/Resume status transition in flight on SIP-2 -> SIP-2's Resume and Cancel disabled
    const htmlUpdatingStatus = renderContent({
      state: makeLoadedState({ sips: [dueSip, pausedSip], dueSips: [dueSip] }),
      updatingStatusId: pausedSip.id,
    });
    assert.ok(
      findButtonsByText(htmlUpdatingStatus, 'aria-label="Resume SIP for Busy Paused Fund"')[0].includes('disabled=""')
    );
    assert.ok(
      findButtonsByText(htmlUpdatingStatus, 'aria-label="Cancel SIP for Busy Paused Fund"')[0].includes('disabled=""')
    );

    // Case C: Batch Execute All in progress -> every SIP's actions disabled
    const htmlBatch = renderContent({
      state: makeLoadedState({ sips: [dueSip, pausedSip], dueSips: [dueSip] }),
      isExecutingAll: true,
    });
    assert.ok(
      findButtonsByText(htmlBatch, 'aria-label="Pause SIP for Busy Active Fund"')[0].includes('disabled=""')
    );
    assert.ok(
      findButtonsByText(htmlBatch, 'aria-label="Resume SIP for Busy Paused Fund"')[0].includes('disabled=""')
    );
  });

  // 10. Execution failure refreshes SIP data and history (and removes dead PRICE_UNAVAILABLE branch)
  it('10. Execution HTTP 400 failure surfaces backend message and SIPManagementView always refreshes in finally', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/auth/csrf')) {
        return new Response(
          JSON.stringify({ success: true, csrfToken: 'csrf-exec-err', scope: 'authenticated' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Insufficient balance in HDFC Savings for ₹5000.00 SIP installment',
          data: {
            success: false,
            status: 'INSUFFICIENT_FUNDS',
            message: 'Insufficient balance in HDFC Savings for ₹5000.00 SIP installment',
          },
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    await assert.rejects(
      () => api.investments.executeSIP('sip-fail-1'),
      (err: unknown) => {
        assert.ok(err instanceof ApiRequestError);
        assert.strictEqual(err.status, 400);
        assert.match(err.message, /Insufficient balance in HDFC Savings/);
        return true;
      }
    );

    // Verify SIPManagementView handler removes dead PRICE_UNAVAILABLE branch and always refreshes in finally
    const viewSource = fs.readFileSync(
      path.resolve(process.cwd(), 'frontend/src/features/investments/pages/SIPManagementView.tsx'),
      'utf-8'
    );
    assert.ok(
      !viewSource.includes('PRICE_UNAVAILABLE'),
      'Dead PRICE_UNAVAILABLE else-branch should be removed from handleExecuteSIP'
    );
    const execStart = viewSource.indexOf('const handleExecuteSIP = async');
    const execEnd = viewSource.indexOf('const handleExecuteAllDue = async');
    assert.ok(execStart !== -1 && execEnd > execStart, 'handleExecuteSIP block must exist');
    const execBody = viewSource.slice(execStart, execEnd);
    const finallyIdx = execBody.indexOf('finally {');
    assert.ok(finallyIdx !== -1, 'handleExecuteSIP must have a finally block');
    const finallyBody = execBody.slice(finallyIdx);
    assert.ok(
      finallyBody.includes('await loadData({ background: true })'),
      'handleExecuteSIP finally block must refresh SIP data and execution history after failures'
    );
  });

  // 11. Execute All reports individual failures cleanly while preserving successes
  it('11. formatExecuteAllSummary reports both successful count and individual failure details cleanly', () => {
    const partial = formatExecuteAllSummary(2, [
      { sipId: 'sip-3', label: 'Axis Small Cap', reason: 'No valid market price available' },
      { sipId: 'sip-4', label: 'HDFC Mid-Cap', reason: 'Source bank account is archived' },
    ]);
    assert.strictEqual(partial.successMessage, 'Successfully executed 2 SIP installments');
    assert.ok(partial.failureMessage);
    assert.ok(partial.failureMessage.includes('2 SIP executions failed'));
    assert.ok(partial.failureMessage.includes('Axis Small Cap: No valid market price available'));
    assert.ok(partial.failureMessage.includes('HDFC Mid-Cap: Source bank account is archived'));

    const singleFail = formatExecuteAllSummary(0, [
      { sipId: 'sip-1', label: 'PPFAS', reason: 'Insufficient balance' },
    ]);
    assert.strictEqual(singleFail.successMessage, null);
    assert.strictEqual(singleFail.failureMessage, 'SIP execution failed — PPFAS: Insufficient balance');

    const allSuccess = formatExecuteAllSummary(1, []);
    assert.strictEqual(allSuccess.successMessage, 'Successfully executed 1 SIP installment');
    assert.strictEqual(allSuccess.failureMessage, null);
  });

  // 12. Create mode excludes inactive bank accounts (and inactive investment accounts/instruments)
  it('12. Create mode excludes inactive bank accounts, investment accounts, and instruments', () => {
    const banks = [
      { id: 'bank-archived', name: 'Closed SBI Bank', currentBalance: '0.00', isActive: false },
      { id: 'bank-active', name: 'Active HDFC Bank', currentBalance: '50000.00', isActive: true },
    ];

    const options = buildSipModalEntityOptions({
      mode: 'create',
      entities: banks,
      formatActiveLabel: (b) => `${b.name} (₹${b.currentBalance})`,
    });

    assert.strictEqual(options.length, 1);
    assert.strictEqual(options[0].id, 'bank-active');
    assert.strictEqual(options[0].isArchived, false);
    assert.ok(!options.some((o) => o.id === 'bank-archived'));

    // Also verify when only archived banks exist, Create mode returns empty array (never auto-selects archived)
    const onlyArchived = buildSipModalEntityOptions({
      mode: 'create',
      entities: [{ id: 'bank-archived', name: 'Closed SBI Bank', currentBalance: '0.00', isActive: false }],
      formatActiveLabel: (b) => b.name,
    });
    assert.deepStrictEqual(onlyArchived, []);
  });

  // 13. Edit mode preserves existing archived linked entities
  it('13. Edit mode preserves linked archived investment account, instrument, and source bank while hiding unrelated archived entities', () => {
    const accounts = [
      { id: 'acc-active', name: 'Zerodha Active', isActive: true },
      { id: 'acc-linked-archived', name: 'Groww Old', isActive: false },
      { id: 'acc-unrelated-archived', name: 'Upstox Unrelated', isActive: false },
    ];

    const options = buildSipModalEntityOptions({
      mode: 'edit',
      entities: accounts,
      formatActiveLabel: (a) => a.name,
      linkedId: 'acc-linked-archived',
      linkedFallbackName: 'Groww Old',
    });

    assert.strictEqual(options.length, 2);
    assert.strictEqual(options[0].id, 'acc-linked-archived');
    assert.strictEqual(options[0].isArchived, true);
    assert.strictEqual(options[1].id, 'acc-active');
    assert.ok(!options.some((o) => o.id === 'acc-unrelated-archived'));

    // Defensive fallback if archived linked entity is absent from the returned entity list
    const fallbackOptions = buildSipModalEntityOptions({
      mode: 'edit',
      entities: [{ id: 'bank-active', name: 'ICICI Active', isActive: true }],
      formatActiveLabel: (b) => b.name,
      linkedId: 'bank-missing-archived',
      linkedFallbackName: 'Legacy Axis Bank',
    });
    assert.strictEqual(fallbackOptions.length, 2);
    assert.strictEqual(fallbackOptions[0].id, 'bank-missing-archived');
    assert.strictEqual(fallbackOptions[0].label, 'Legacy Axis Bank (Archived)');
    assert.strictEqual(fallbackOptions[0].isArchived, true);
  });

  // 14. Archived entity labels render clearly
  it('14. Archived entity options render with a clear (Archived) suffix while active entities do not', () => {
    const instruments = [
      { id: 'inst-arch', name: 'Franklin Ultra Short', symbol: 'FUSF', isActive: false },
      { id: 'inst-act', name: 'Parag Parikh Flexi Cap', symbol: 'PPFAS', isActive: true },
    ];

    const options = buildSipModalEntityOptions({
      mode: 'edit',
      entities: instruments,
      formatActiveLabel: (i) => `${i.name} (${i.symbol})`,
      linkedId: 'inst-arch',
      linkedFallbackName: 'Franklin Ultra Short',
    });

    assert.strictEqual(options[0].label, 'Franklin Ultra Short (FUSF) (Archived)');
    assert.strictEqual(options[1].label, 'Parag Parikh Flexi Cap (PPFAS)');
  });

  // 15. Asia/Kolkata date defaults
  it('15. getIndiaTodayDateParts computes IST date and dayOfMonth accurately across UTC midnight boundaries', () => {
    // 2026-04-10 19:00 UTC is 2026-04-11 00:30 IST (+05:30)
    const acrossMidnight = getIndiaTodayDateParts(new Date('2026-04-10T19:00:00.000Z'));
    assert.deepStrictEqual(acrossMidnight, {
      isoDate: '2026-04-11',
      dayOfMonth: 11,
    });

    // 2026-12-31 19:30 UTC is 2027-01-01 01:00 IST (+05:30)
    const acrossYearEnd = getIndiaTodayDateParts(new Date('2026-12-31T19:30:00.000Z'));
    assert.deepStrictEqual(acrossYearEnd, {
      isoDate: '2027-01-01',
      dayOfMonth: 1,
    });

    // 2026-04-10 18:00 UTC is 2026-04-10 23:30 IST (still April 10)
    const beforeIstMidnight = getIndiaTodayDateParts(new Date('2026-04-10T18:00:00.000Z'));
    assert.deepStrictEqual(beforeIstMidnight, {
      isoDate: '2026-04-10',
      dayOfMonth: 10,
    });
  });

  // 16. Initial loading state
  it('16. Initial loading state renders loading message without flashing zero KPIs or empty state', () => {
    const initialState = createInitialSipManagementState();
    assert.strictEqual(initialState.isLoading, true);
    assert.strictEqual(initialState.hasLoadedOnce, false);

    const html = renderContent({ state: initialState });
    assert.ok(html.includes('SIP Management &amp; Schedules'));
    assert.ok(html.includes('Loading SIP plans and schedules...'));
    assert.ok(!html.includes('No SIP Plans Found'), 'Must not flash empty state during initial load');
    assert.ok(!html.includes('Active SIP Plans'), 'Must not flash 0 KPI cards during initial load');

    // Also verify top-level SIPManagementView renders initial loading state cleanly
    const wrapperHtml = renderToStaticMarkup(
      React.createElement(ToastProvider, null, React.createElement(SIPManagementView, {}))
    );
    assert.ok(wrapperHtml.includes('SIP Management'));
    assert.ok(wrapperHtml.includes('Loading SIP plans and schedules...'));
    assert.ok(!wrapperHtml.includes('No SIP Plans Found'));
  });

  // 17. Error and Retry state
  it('17. Initial load failure renders dedicated error state with Try Again button instead of empty state', () => {
    let state: SIPManagementState = createInitialSipManagementState();
    state = sipManagementReducer(state, { type: 'FETCH_START', requestId: 1 });
    state = sipManagementReducer(state, {
      type: 'FETCH_ERROR',
      requestId: 1,
      error: 'Database temporarily unavailable',
    });

    assert.strictEqual(state.isLoading, false);
    assert.strictEqual(state.hasLoadedOnce, false);
    assert.strictEqual(state.errorMsg, 'Database temporarily unavailable');

    const html = renderContent({ state });
    assert.ok(html.includes('Error loading SIP plans'));
    assert.ok(html.includes('Database temporarily unavailable'));
    assert.ok(html.includes('Try Again'));
    assert.ok(!html.includes('No SIP Plans Found'), 'Must not disguise load error as empty state');
    assert.ok(!html.includes('Active SIP Plans'), 'Must not display misleading zero KPIs on initial error');
  });

  // 18. Empty state after successful empty response
  it('18. Renders empty state cleanly after a successful load returning zero SIP plans', () => {
    let state: SIPManagementState = createInitialSipManagementState();
    state = sipManagementReducer(state, { type: 'FETCH_START', requestId: 1 });
    state = sipManagementReducer(state, {
      type: 'FETCH_SUCCESS',
      requestId: 1,
      sips: [],
      dueSips: [],
      executions: [],
      executionsTotal: 0,
    });

    assert.strictEqual(state.hasLoadedOnce, true);
    assert.strictEqual(state.isLoading, false);
    assert.strictEqual(state.errorMsg, null);

    const html = renderContent({ state });
    assert.ok(html.includes('No SIP Plans Found'));
    assert.ok(html.includes('Create First SIP Plan'));
    assert.ok(html.includes('Active SIP Plans'));
  });

  // 19. Execution history displays backend total count
  it('19. Execution history tab and KPI card display backend executionsTotal instead of capped page item count', () => {
    const exec1 = makeExecution({ id: 'exec-1' });
    const exec2 = makeExecution({ id: 'exec-2' });

    const html = renderContent({
      state: makeLoadedState({
        sips: [makeSip()],
        executions: [exec1, exec2],
        executionsTotal: 87,
      }),
      activeTab: 'history',
    });

    assert.ok(
      html.includes('Execution History (87)'),
      'Execution History tab label must use backend total (87), not page slice length (2)'
    );
    assert.ok(!html.includes('Execution History (2)'));

    const kpiCardMatch = html.match(/Executed Transactions[\s\S]*?<h3[^>]*>(\d+)<\/h3>/);
    assert.ok(kpiCardMatch, 'Expected Executed Transactions KPI card');
    assert.strictEqual(kpiCardMatch[1], '87', 'Executed Transactions KPI must display backend total 87');
  });

  // 20. Stale response protection
  it('20. sipManagementReducer discards out-of-order stale FETCH_SUCCESS and FETCH_ERROR responses', () => {
    let state: SIPManagementState = createInitialSipManagementState();

    // Request 1 starts
    state = sipManagementReducer(state, { type: 'FETCH_START', requestId: 1 });
    // Request 2 starts before Request 1 finishes
    state = sipManagementReducer(state, { type: 'FETCH_START', requestId: 2 });

    const freshSip = makeSip({ id: 'sip-fresh', instrumentName: 'Fresh SIP Plan' });
    const staleSip = makeSip({ id: 'sip-stale', instrumentName: 'Stale SIP Plan' });

    // Request 2 resolves first
    state = sipManagementReducer(state, {
      type: 'FETCH_SUCCESS',
      requestId: 2,
      sips: [freshSip],
      dueSips: [],
      executions: [makeExecution({ id: 'exec-fresh' })],
      executionsTotal: 42,
    });
    assert.strictEqual(state.sips[0].id, 'sip-fresh');
    assert.strictEqual(state.executionsTotal, 42);

    // Late Request 1 resolves afterwards -> MUST BE IGNORED
    state = sipManagementReducer(state, {
      type: 'FETCH_SUCCESS',
      requestId: 1,
      sips: [staleSip],
      dueSips: [staleSip],
      executions: [],
      executionsTotal: 0,
    });
    assert.strictEqual(state.sips.length, 1);
    assert.strictEqual(state.sips[0].id, 'sip-fresh');
    assert.strictEqual(state.dueSips.length, 0);
    assert.strictEqual(state.executionsTotal, 42);

    // Late Request 1 error afterwards -> MUST BE IGNORED
    state = sipManagementReducer(state, {
      type: 'FETCH_ERROR',
      requestId: 1,
      error: 'Stale network timeout',
    });
    assert.strictEqual(state.errorMsg, null);
    assert.strictEqual(state.sips[0].id, 'sip-fresh');
  });
});

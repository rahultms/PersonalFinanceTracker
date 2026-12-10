/**
 * Phase 12A — Step 4: Insurance Frontend UI, Routing & API Client Verification Suite
 *
 * Verifies:
 *  1. Routing & Sidebar promotion (Insurance active navigation, no Preview badge,
 *     Reminders/Reports Preview badges preserved, AppRoutes renders InsuranceView).
 *  2. Pure UI helpers & domain guards (UTC calendar formatting, delete eligibility,
 *     HTTP 401/403/404/409 error mapping, idempotency key generation).
 *  3. SSR component rendering (Dashboard KPIs without Phase 12B pending-installment leakage,
 *     Renewals buckets, Payments ledger, PolicyFormModal create & locked-term modes,
 *     AmendTermModal, RenewPolicyModal, RecordPaymentModal, and InsuranceView shell).
 *  4. Live frontend `api.insurance.*` client integration against an isolated temporary
 *     embedded PGlite Express server (all 14 endpoints + top-level envelope metadata).
 */

import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'phase12a_step4_insurance_frontend_jwt_secret_minimum_64_chars_long';
process.env.AUTH_COOKIE_SECURE = 'false';
process.env.AUTH_COOKIE_SAMESITE = 'lax';
process.env.ALLOW_BEARER_AUTH_FALLBACK = 'false';

import { normalizeNavView, getViewTitle } from '../frontend/src/app/routes/routeConfig.ts';
import { Sidebar } from '../frontend/src/components/layout/Sidebar.tsx';
import { AppRoutes } from '../frontend/src/app/AppRoutes.tsx';
import { AuthProvider } from '../frontend/src/context/AuthContext.tsx';
import { ToastProvider } from '../frontend/src/components/common/Toast.tsx';
import {
  InsuranceDashboardSection,
  addCalendarDays,
  canPermanentlyDeletePolicy,
  formatCalendarDate,
  formatInsuranceApiError,
  generateIdempotencyKey,
} from '../frontend/src/features/insurance/components/InsuranceDashboardSection.tsx';
import { InsuranceRenewalsSection } from '../frontend/src/features/insurance/components/InsuranceRenewalsSection.tsx';
import { InsurancePaymentsSection } from '../frontend/src/features/insurance/components/InsurancePaymentsSection.tsx';
import { PolicyFormModal } from '../frontend/src/features/insurance/components/PolicyFormModal.tsx';
import { PolicyDetailModal } from '../frontend/src/features/insurance/components/PolicyDetailModal.tsx';
import { AmendTermModal } from '../frontend/src/features/insurance/components/AmendTermModal.tsx';
import { RenewPolicyModal } from '../frontend/src/features/insurance/components/RenewPolicyModal.tsx';
import { RecordPaymentModal } from '../frontend/src/features/insurance/components/RecordPaymentModal.tsx';
import { InsuranceView } from '../frontend/src/features/insurance/pages/InsuranceView.tsx';
import {
  Modal,
  attachModalLifecycle,
  getModalStackIndex,
  getModalStackZClass,
  getOpenModalStack,
  isTopModal,
  pushModalToStack,
  removeModalFromStack,
} from '../frontend/src/components/common/Modal.tsx';
import type {
  InsuranceDashboardData,
  InsurancePolicy,
  InsurancePolicyDetail,
  InsurancePremiumPayment,
  InsuranceRenewalsData,
} from '../frontend/src/types/index.ts';

import { closeDb, initDb } from '../backend/src/db/index.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { createApp } from '../backend/src/app.ts';
import { resetAllRateLimiters } from '../backend/src/middleware/rate-limit.middleware.ts';
import { getIndiaBusinessDateString } from '../backend/src/utils/validation.ts';

class MockStorage implements Storage {
  private store = new Map<string, string>();
  get length(): number {
    return this.store.size;
  }
  clear(): void {
    this.store.clear();
  }
  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
}

function makeSamplePolicy(overrides: Partial<InsurancePolicy> = {}): InsurancePolicy {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    userId: '22222222-2222-4222-8222-222222222222',
    policyName: 'Family Floater Health',
    provider: 'HDFC ERGO',
    policyNumber: 'POL-HEALTH-001',
    policyType: 'HEALTH',
    insuredMembers: 'Self, Spouse',
    status: 'ACTIVE',
    effectiveStatus: 'ACTIVE',
    renewalStatus: 'UPCOMING',
    isTermExpired: false,
    daysUntilRenewal: 12,
    daysUntilExpiry: 27,
    archivedFromStatus: null,
    archivedAt: null,
    isActive: true,
    nomineeName: 'Priya Sharma',
    nomineeRelation: 'Spouse',
    nomineeContact: '9876543210',
    notes: 'Cashless hospital network included',
    currentTermId: '33333333-3333-4333-8333-333333333333',
    sumInsured: '1500000.00',
    premiumAmount: '24000.00',
    premiumFrequency: 'ANNUAL',
    annualizedPremium: '24000.00',
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    renewalDate: '2026-12-16',
    termCount: 1,
    currentTermPaymentCount: 0,
    paymentCount: 0,
    amendmentCount: 0,
    totalPaidAmount: '0.00',
    isCurrentTermLocked: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeSamplePayment(overrides: Partial<InsurancePremiumPayment> = {}): InsurancePremiumPayment {
  return {
    id: '44444444-4444-4444-8444-444444444444',
    userId: '22222222-2222-4222-8222-222222222222',
    policyId: '11111111-1111-4111-8111-111111111111',
    policyTermId: '33333333-3333-4333-8333-333333333333',
    policyName: 'Family Floater Health',
    provider: 'HDFC ERGO',
    policyNumber: 'POL-HEALTH-001',
    policyType: 'HEALTH',
    termNumber: 1,
    paymentDate: '2026-01-05',
    amountPaid: '24000.00',
    paymentMethod: 'UPI',
    referenceNumber: 'UTR-99887766',
    billingPeriodStart: '2026-01-01',
    billingPeriodEnd: '2026-12-31',
    notes: 'Annual premium',
    createdAt: '2026-01-05T10:00:00.000Z',
    updatedAt: '2026-01-05T10:00:00.000Z',
    ...overrides,
  };
}

describe('Phase 12A — Step 4: Insurance Frontend Unit & SSR Rendering Suite', () => {
  let originalLocalStorage: unknown;

  beforeEach(() => {
    originalLocalStorage = (globalThis as Record<string, unknown>).localStorage;
    (globalThis as Record<string, unknown>).localStorage = new MockStorage();
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).localStorage = originalLocalStorage;
  });

  it('1. Route config and Sidebar promote Insurance out of Preview while preserving Reminders/Reports preview badges', () => {
    assert.equal(normalizeNavView('insurance'), 'insurance');
    assert.equal(normalizeNavView('insurance-policies'), 'insurance');
    assert.equal(normalizeNavView('policies'), 'insurance');
    assert.equal(getViewTitle('insurance'), 'Insurance Policies');

    const markup = renderToStaticMarkup(
      React.createElement(Sidebar, {
        currentView: 'insurance',
        onSelectView: () => {},
        isOpen: true,
        onClose: () => {},
      })
    );

    assert.ok(markup.includes('id="nav-item-insurance"'), 'Sidebar must include nav-item-insurance');
    assert.ok(markup.includes('aria-current="page"'), 'Active insurance item must mark aria-current');
    assert.ok(
      markup.includes('bg-violet-50 text-violet-700') &&
        markup.includes('dark:bg-violet-600/15 dark:text-violet-200'),
      'Active insurance navigation item must use canonical violet dual-theme active styling'
    );

    // Ensure Insurance button itself does NOT contain a Preview pill
    const insuranceButtonMatch = markup.match(/<button[^>]*id="nav-item-insurance"[\s\S]*?<\/button>/);
    assert.ok(insuranceButtonMatch, 'Should extract nav-item-insurance button markup');
    assert.ok(
      !insuranceButtonMatch![0].includes('Preview'),
      'Insurance sidebar item must no longer display a Preview badge'
    );

    // Reminders & Reports keep Preview badges
    assert.ok(markup.includes('Reminders') && markup.includes('Reports') && markup.includes('Preview'));
  });

  it('2. AppRoutes renders InsuranceView instead of FutureModulePlaceholder for insurance view', () => {
    const markup = renderToStaticMarkup(
      React.createElement(
        AuthProvider,
        null,
        React.createElement(
          ToastProvider,
          null,
          React.createElement(AppRoutes, {
            currentView: 'insurance',
            refreshKey: 1,
            onNavigate: () => {},
            onTriggerRefresh: () => {},
            onOpenTransactionModal: () => {},
            onOpenAccountModal: () => {},
            onOpenAssetModal: () => {},
            onOpenLiabilityModal: () => {},
            onOpenInvestAccountModal: () => {},
            onOpenInvestTransactionModal: () => {},
          })
        )
      )
    );

    assert.ok(markup.includes('Insurance Policies'), 'AppRoutes must render InsuranceView header');
    assert.ok(markup.includes('Add Policy'), 'AppRoutes must render Add Policy primary action');
    assert.ok(
      !markup.includes('FutureModulePlaceholder') && !markup.includes('Coming Soon'),
      'Insurance view must not render placeholder UI'
    );
  });

  it('3. Pure helpers format UTC dates safely, check delete eligibility, and map domain errors', () => {
    assert.equal(formatCalendarDate('2026-04-01'), '1 Apr 2026');
    assert.equal(formatCalendarDate(null), '—');
    assert.equal(addCalendarDays('2026-12-31', 1), '2027-01-01');

    const unused = makeSamplePolicy({ paymentCount: 0, termCount: 1, amendmentCount: 0 });
    const paid = makeSamplePolicy({ paymentCount: 1, termCount: 1, amendmentCount: 0 });
    const renewed = makeSamplePolicy({ paymentCount: 0, termCount: 2, amendmentCount: 0 });
    const amended = makeSamplePolicy({ paymentCount: 0, termCount: 1, amendmentCount: 1 });
    assert.equal(canPermanentlyDeletePolicy(unused), true);
    assert.equal(canPermanentlyDeletePolicy(paid), false);
    assert.equal(canPermanentlyDeletePolicy(renewed), false);
    assert.equal(canPermanentlyDeletePolicy(amended), false);

    assert.match(formatInsuranceApiError({ status: 401 }, 'fallback'), /session has expired/i);
    assert.match(
      formatInsuranceApiError({ status: 403, code: 'CSRF_INVALID' }, 'fallback'),
      /security verification/i
    );
    assert.match(
      formatInsuranceApiError({ status: 409, code: 'TERM_LOCKED_AFTER_PAYMENTS' }, 'fallback'),
      /locked|amend/i
    );
    assert.match(
      formatInsuranceApiError({ status: 409, code: 'RENEWAL_DATE_OVERLAP' }, 'fallback'),
      /overlap/i
    );

    const k1 = generateIdempotencyKey('pay');
    const k2 = generateIdempotencyKey('pay');
    assert.ok(k1.startsWith('pay_') && k2.startsWith('pay_') && k1 !== k2);
  });

  it('4. Dashboard, Renewals, Payments, and Modals render cleanly without Phase 12B pending-installment KPIs', () => {
    const activePolicy = makeSamplePolicy();
    const lockedPolicy = makeSamplePolicy({
      id: '55555555-5555-4555-8555-555555555555',
      policyName: 'Term Life Shield',
      policyType: 'TERM',
      paymentCount: 2,
      isCurrentTermLocked: true,
    });
    const lapsedPolicy = makeSamplePolicy({
      id: '66666666-6666-4666-8666-666666666666',
      policyName: 'Car Comprehensive',
      policyType: 'VEHICLE',
      status: 'LAPSED',
      effectiveStatus: 'LAPSED',
      renewalStatus: 'LAPSED',
    });

    const dashboardData: InsuranceDashboardData = {
      asOfDate: '2026-12-04',
      renewalWindowDays: 30,
      totalActivePolicies: 2,
      totalSumInsured: '6500000.00',
      annualizedPremium: '48000.00',
      totalPaidAllTime: '48000.00',
      totalPaidYtd: '24000.00',
      upcomingRenewalsCount: 1,
      overdueRenewalsCount: 0,
      expiredPoliciesCount: 0,
      lapsedPoliciesCount: 1,
      cancelledPoliciesCount: 0,
      archivedPoliciesCount: 0,
      distributionByType: [
        {
          policyType: 'HEALTH',
          count: 1,
          totalSumInsured: '1500000.00',
          annualizedPremium: '24000.00',
          percentage: 23.1,
        },
        {
          policyType: 'TERM',
          count: 1,
          totalSumInsured: '5000000.00',
          annualizedPremium: '24000.00',
          percentage: 76.9,
        },
      ],
      upcomingRenewals: [activePolicy],
      overdueRenewals: [],
      recentPayments: [makeSamplePayment()],
    };

    const dashMarkup = renderToStaticMarkup(
      React.createElement(InsuranceDashboardSection, {
        dashboard: dashboardData,
        isLoading: false,
        error: null,
        currency: 'INR',
        renewalWindowDays: 30,
        onChangeRenewalWindow: () => {},
        onRetry: () => {},
        onViewPolicy: () => {},
        onRenewPolicy: () => {},
        onNavigateTab: () => {},
        onCreatePolicy: () => {},
      })
    );

    assert.ok(dashMarkup.includes('Active Policies'));
    assert.ok(dashMarkup.includes('Total Sum Insured'));
    assert.ok(dashMarkup.includes('Annualized Premium'));
    assert.ok(dashMarkup.includes('Total Premiums Paid'));
    assert.ok(dashMarkup.includes('Paid in 2026 (YTD)'));
    assert.ok(dashMarkup.includes('Upcoming Renewals'));
    assert.ok(dashMarkup.includes('Expired Policies'));
    assert.ok(dashMarkup.includes('Lapsed Policies'));
    assert.ok(
      !dashMarkup.toLowerCase().includes('pending premium') &&
        !dashMarkup.toLowerCase().includes('pending installment') &&
        !dashMarkup.toLowerCase().includes('upcoming installment'),
      'Dashboard must not invent or display pending premium installment KPIs (deferred to Phase 12B)'
    );

    const renewalsData: InsuranceRenewalsData = {
      asOfDate: '2026-12-04',
      windowDays: 30,
      upcomingRenewals: [activePolicy],
      overdueRenewals: [],
      expiredPolicies: [],
      lapsedPolicies: [lapsedPolicy],
    };
    const renewalsMarkup = renderToStaticMarkup(
      React.createElement(InsuranceRenewalsSection, {
        renewals: renewalsData,
        isLoading: false,
        error: null,
        currency: 'INR',
        windowDays: 30,
        onChangeWindowDays: () => {},
        onRetry: () => {},
        onViewPolicy: () => {},
        onRenewPolicy: () => {},
      })
    );
    assert.ok(renewalsMarkup.includes('Family Floater Health'));
    assert.ok(renewalsMarkup.includes('Reinstate &amp; Renew'));

    const paymentsMarkup = renderToStaticMarkup(
      React.createElement(InsurancePaymentsSection, {
        paymentsResult: {
          items: [makeSamplePayment()],
          total: 1,
          page: 1,
          limit: 15,
          totalPages: 1,
        },
        policies: [activePolicy],
        filters: { policyId: '', paymentMethod: '', startDate: '', endDate: '', page: 1 },
        isLoading: false,
        error: null,
        currency: 'INR',
        onChangeFilters: () => {},
        onResetFilters: () => {},
        onRetry: () => {},
        onViewPolicy: () => {},
        onRecordPaymentClick: () => {},
      })
    );
    assert.ok(paymentsMarkup.includes('UTR-99887766'));
    assert.ok(paymentsMarkup.includes('Family Floater Health'));

    // Locked-term edit form clearly locks coverage/financial fields and provides Amend Current Term
    const lockedFormMarkup = renderToStaticMarkup(
      React.createElement(PolicyFormModal, {
        isOpen: true,
        onClose: () => {},
        policy: lockedPolicy,
        onSuccess: () => {},
        onOpenAmendTerm: () => {},
      })
    );
    assert.ok(lockedFormMarkup.includes('Coverage, premium, and date fields are locked on direct edit'));
    assert.ok(lockedFormMarkup.includes('Amend Current Term'));

    // AmendTermModal renders mandatory reason and audit notice
    const amendMarkup = renderToStaticMarkup(
      React.createElement(AmendTermModal, {
        isOpen: true,
        onClose: () => {},
        policy: lockedPolicy,
        onSuccess: () => {},
      })
    );
    assert.ok(amendMarkup.includes('Amend Current Policy Term'));
    assert.ok(amendMarkup.includes('Amendment Reason'));

    // RenewPolicyModal renders lapsed reinstatement checkbox when status === LAPSED
    const renewMarkup = renderToStaticMarkup(
      React.createElement(RenewPolicyModal, {
        isOpen: true,
        onClose: () => {},
        policy: lapsedPolicy,
        onSuccess: () => {},
      })
    );
    assert.ok(renewMarkup.includes('Reinstate &amp; Renew Policy'));
    assert.ok(renewMarkup.includes('Confirm Lapsed Policy Reinstatement'));

    // RecordPaymentModal renders non-mutating date notice
    const paymentModalMarkup = renderToStaticMarkup(
      React.createElement(RecordPaymentModal, {
        isOpen: true,
        onClose: () => {},
        policy: activePolicy,
        policies: [activePolicy],
        onSuccess: () => {},
      })
    );
    assert.ok(paymentModalMarkup.includes('Record Premium Payment'));
    assert.ok(
      paymentModalMarkup.toLowerCase().includes('renewal') ||
        paymentModalMarkup.toLowerCase().includes('payment')
    );

    // InsuranceView mounts cleanly under providers
    const viewMarkup = renderToStaticMarkup(
      React.createElement(
        AuthProvider,
        null,
        React.createElement(ToastProvider, null, React.createElement(InsuranceView))
      )
    );
    assert.ok(viewMarkup.includes('Overview &amp; Policies'));
    assert.ok(viewMarkup.includes('Policy Directory'));
  });

  it('5. Modal stack handles nested parent/child Escape, scroll-lock restoration, StrictMode cleanup, and PolicyFormModal visibility from PolicyDetailModal (H-1)', () => {
    const originalWindow = (globalThis as Record<string, unknown>).window;
    const originalDocument = (globalThis as Record<string, unknown>).document;

    const listeners = new Map<string, Set<(e: KeyboardEvent) => void>>();
    const mockWindow = {
      addEventListener(type: string, fn: (e: KeyboardEvent) => void) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener(type: string, fn: (e: KeyboardEvent) => void) {
        listeners.get(type)?.delete(fn);
      },
      dispatchKeyDown(key: string) {
        const set = listeners.get('keydown');
        if (!set) return;
        let stopped = false;
        const evt = {
          key,
          stopPropagation() {
            stopped = true;
          },
        } as unknown as KeyboardEvent;
        for (const fn of Array.from(set)) {
          fn(evt);
          if (stopped) break;
        }
      },
    };
    const mockBody = { style: { overflow: 'auto' } };

    (globalThis as Record<string, unknown>).window = mockWindow;
    (globalThis as Record<string, unknown>).document = { body: mockBody };

    try {
      // 1. Open parent modal (including StrictMode mount -> cleanup -> remount cycle)
      let parentCloseCount = 0;
      let childCloseCount = 0;

      const parentCleanupStrict = attachModalLifecycle('modal-parent', () => {
        parentCloseCount += 1;
      });
      assert.equal(mockBody.style.overflow, 'hidden');
      parentCleanupStrict();
      assert.equal(mockBody.style.overflow, 'auto', 'StrictMode cleanup must restore original overflow');
      assert.deepEqual(getOpenModalStack(), []);

      const parentCleanup = attachModalLifecycle('modal-parent', () => {
        parentCloseCount += 1;
      });
      // Duplicate push must not create duplicate stack entries
      assert.equal(pushModalToStack('modal-parent'), 0);
      assert.deepEqual(getOpenModalStack(), ['modal-parent']);
      assert.equal(mockBody.style.overflow, 'hidden');

      // 2. Open child modal while parent stays open (including StrictMode cycle)
      const childCleanupStrict = attachModalLifecycle('modal-child', () => {
        childCloseCount += 1;
      });
      assert.deepEqual(getOpenModalStack(), ['modal-parent', 'modal-child']);
      childCleanupStrict();
      assert.deepEqual(getOpenModalStack(), ['modal-parent']);
      assert.equal(
        mockBody.style.overflow,
        'hidden',
        'StrictMode cleanup of child must keep body scroll locked while parent is open'
      );

      const childCleanup = attachModalLifecycle('modal-child', () => {
        childCloseCount += 1;
      });
      assert.deepEqual(getOpenModalStack(), ['modal-parent', 'modal-child']);
      assert.equal(getModalStackIndex('modal-parent'), 0);
      assert.equal(getModalStackIndex('modal-child'), 1);
      assert.equal(getModalStackZClass(0), 'z-50');
      assert.equal(getModalStackZClass(1), 'z-[60]');
      assert.equal(isTopModal('modal-parent'), false);
      assert.equal(isTopModal('modal-child'), true);

      // 3. Pressing Escape closes ONLY the child; parent remains open
      mockWindow.dispatchKeyDown('Escape');
      assert.equal(childCloseCount, 1, 'Escape must close topmost child modal');
      assert.equal(parentCloseCount, 0, 'Escape must NOT close parent modal behind child');

      // 4. Child unmounts; parent stays open and body scroll remains locked
      childCleanup();
      assert.deepEqual(getOpenModalStack(), ['modal-parent']);
      assert.equal(isTopModal('modal-parent'), true);
      assert.equal(
        mockBody.style.overflow,
        'hidden',
        'Body scroll must remain locked after child closes while parent is open'
      );

      // 5. Pressing Escape now closes parent, and closing parent restores original overflow ('auto')
      mockWindow.dispatchKeyDown('Escape');
      assert.equal(parentCloseCount, 1, 'Escape must close parent once it is topmost');
      parentCleanup();
      assert.deepEqual(getOpenModalStack(), []);
      assert.equal(
        mockBody.style.overflow,
        'auto',
        'Original body overflow value must restore after last modal closes'
      );

      // Removing a non-existent modal must be a safe no-op
      removeModalFromStack('modal-unknown');
      assert.equal(mockBody.style.overflow, 'auto');

      // 6. Verify InsuranceView mounts PolicyFormModal after PolicyDetailModal so Edit Policy from
      //    PolicyDetailModal renders visibly above PolicyDetailModal and remains usable
      const insuranceViewSource = fs.readFileSync(
        path.resolve(process.cwd(), 'frontend/src/features/insurance/pages/InsuranceView.tsx'),
        'utf8'
      );
      const detailModalPos = insuranceViewSource.indexOf('<PolicyDetailModal');
      const formModalPos = insuranceViewSource.indexOf('<PolicyFormModal');
      assert.ok(detailModalPos !== -1 && formModalPos !== -1);
      assert.ok(
        formModalPos > detailModalPos,
        'PolicyFormModal must mount after PolicyDetailModal in InsuranceView so Edit Policy is visible above detail view'
      );

      // Render PolicyDetailModal and PolicyFormModal simultaneously to verify both render cleanly and form controls are present
      const activeDetail: InsurancePolicyDetail = {
        ...makeSamplePolicy(),
        terms: [],
        amendments: [],
        payments: [],
      };
      const stackedMarkup = renderToStaticMarkup(
        React.createElement(
          React.Fragment,
          null,
          React.createElement(PolicyDetailModal, {
            isOpen: true,
            policyId: activeDetail.id,
            initialDetail: activeDetail,
            currency: 'INR',
            onClose: () => {},
            onEdit: () => {},
            onAmendTerm: () => {},
            onRenew: () => {},
            onRecordPayment: () => {},
            onArchive: () => {},
            onRestore: () => {},
            onDelete: () => {},
          }),
          React.createElement(PolicyFormModal, {
            isOpen: true,
            onClose: () => {},
            policy: activeDetail,
            onSuccess: () => {},
          })
        )
      );
      assert.ok(stackedMarkup.includes('Family Floater Health'));
      assert.ok(stackedMarkup.includes('Edit Insurance Policy'));
      assert.ok(stackedMarkup.includes('Save Changes'));
      assert.ok(
        stackedMarkup.indexOf('Edit Insurance Policy') > stackedMarkup.indexOf('Edit Policy'),
        'PolicyFormModal markup must appear after PolicyDetailModal markup when opened from detail view'
      );
    } finally {
      // Ensure clean stack teardown even if an assertion throws
      for (const id of getOpenModalStack()) {
        removeModalFromStack(id);
      }
      (globalThis as Record<string, unknown>).window = originalWindow;
      (globalThis as Record<string, unknown>).document = originalDocument;
    }
  });

  it('6. PolicyDetailModal hides Edit on archived policies, shows Restore, and keeps Edit on active policies (M-1)', () => {
    const activeDetail: InsurancePolicyDetail = {
      ...makeSamplePolicy({ status: 'ACTIVE', effectiveStatus: 'ACTIVE', isActive: true }),
      terms: [
        {
          id: '33333333-3333-4333-8333-333333333333',
          userId: '22222222-2222-4222-8222-222222222222',
          policyId: '11111111-1111-4111-8111-111111111111',
          termNumber: 1,
          startDate: '2026-01-01',
          endDate: '2026-12-31',
          renewalDate: '2026-12-16',
          sumInsured: '1500000.00',
          premiumAmount: '24000.00',
          premiumFrequency: 'ANNUAL',
          termStatus: 'ACTIVE',
          renewedAt: null,
          notes: null,
          paymentCount: 0,
          totalPaidAmount: '0.00',
          gapDaysFromPreviousTerm: null,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      amendments: [],
      payments: [],
    };

    const archivedWithHistoryDetail: InsurancePolicyDetail = {
      ...activeDetail,
      status: 'ARCHIVED',
      effectiveStatus: 'ARCHIVED',
      renewalStatus: 'NOT_APPLICABLE',
      isActive: false,
      archivedFromStatus: 'ACTIVE',
      archivedAt: '2026-06-01T00:00:00.000Z',
      paymentCount: 1,
      currentTermPaymentCount: 1,
      isCurrentTermLocked: true,
    };

    const archivedUnusedDetail: InsurancePolicyDetail = {
      ...activeDetail,
      status: 'ARCHIVED',
      effectiveStatus: 'ARCHIVED',
      renewalStatus: 'NOT_APPLICABLE',
      isActive: false,
      archivedFromStatus: 'ACTIVE',
      archivedAt: '2026-06-01T00:00:00.000Z',
      paymentCount: 0,
      termCount: 1,
      amendmentCount: 0,
    };

    const renderDetail = (detail: InsurancePolicyDetail) =>
      renderToStaticMarkup(
        React.createElement(PolicyDetailModal, {
          isOpen: true,
          policyId: detail.id,
          initialDetail: detail,
          currency: 'INR',
          onClose: () => {},
          onEdit: () => {},
          onAmendTerm: () => {},
          onRenew: () => {},
          onRecordPayment: () => {},
          onArchive: () => {},
          onRestore: () => {},
          onDelete: () => {},
        })
      );

    const hasActionButton = (markup: string, label: string): boolean => {
      const buttonMatches = markup.match(/<button\b[\s\S]*?<\/button>/g) || [];
      return buttonMatches.some((btn) => btn.replace(/<[^>]+>/g, '').trim() === label);
    };

    // Active policy: Edit Policy is visible, Archive is visible, Restore is hidden
    const activeMarkup = renderDetail(activeDetail);
    assert.equal(hasActionButton(activeMarkup, 'Edit Policy'), true, 'Active policy must show Edit Policy button');
    assert.equal(hasActionButton(activeMarkup, 'Archive'), true, 'Active policy must show Archive button');
    assert.equal(hasActionButton(activeMarkup, 'Restore'), false, 'Active policy must not show Restore button');

    // Archived policy with history: Edit Policy & Edit Metadata are hidden; Restore is visible; Delete is hidden
    const archivedHistoryMarkup = renderDetail(archivedWithHistoryDetail);
    assert.equal(
      hasActionButton(archivedHistoryMarkup, 'Edit Policy'),
      false,
      'Archived policy must hide Edit Policy button'
    );
    assert.equal(
      hasActionButton(archivedHistoryMarkup, 'Edit Metadata'),
      false,
      'Archived policy must hide Edit Metadata button'
    );
    assert.equal(
      hasActionButton(archivedHistoryMarkup, 'Restore'),
      true,
      'Archived policy must show Restore button'
    );
    assert.equal(
      hasActionButton(archivedHistoryMarkup, 'Amend Term'),
      false,
      'Archived policy must hide Amend Term button'
    );
    assert.equal(
      hasActionButton(archivedHistoryMarkup, 'Renew Policy'),
      false,
      'Archived policy must hide Renew Policy button'
    );
    assert.equal(
      hasActionButton(archivedHistoryMarkup, 'Record Payment'),
      false,
      'Archived policy must hide Record Payment button'
    );
    assert.equal(
      hasActionButton(archivedHistoryMarkup, 'Delete'),
      false,
      'Archived policy with payment history must hide Delete button'
    );

    // Archived unused policy: Edit remains hidden; Restore and Delete remain visible
    const archivedUnusedMarkup = renderDetail(archivedUnusedDetail);
    assert.equal(
      hasActionButton(archivedUnusedMarkup, 'Edit Policy'),
      false,
      'Archived unused policy must hide Edit Policy button'
    );
    assert.equal(
      hasActionButton(archivedUnusedMarkup, 'Edit Metadata'),
      false,
      'Archived unused policy must hide Edit Metadata button'
    );
    assert.equal(
      hasActionButton(archivedUnusedMarkup, 'Restore'),
      true,
      'Archived unused policy must show Restore button'
    );
    assert.equal(
      hasActionButton(archivedUnusedMarkup, 'Delete'),
      true,
      'Archived unused policy must still expose eligible permanent Delete'
    );

    // Confirm Modal base rendering still works cleanly
    const singleModalMarkup = renderToStaticMarkup(
      React.createElement(Modal, {
        isOpen: true,
        onClose: () => {},
        title: 'Stack Base Check',
        children: React.createElement('div', null, 'Content'),
      })
    );
    assert.ok(singleModalMarkup.includes('z-50'));
  });
});

describe('Phase 12A — Step 4: Live Frontend api.insurance Client Integration Suite', () => {
  let tmpDir: string;
  let server: http.Server;
  let baseUrl: string;
  let today: string;
  let originalFetch: typeof globalThis.fetch;
  let originalDocument: unknown;
  let cookieJar: Map<string, string>;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-phase12a-step4-fe-'));
    await closeDb();
    await initDb({ dataDir: tmpDir });
    await runMigrations();
    resetAllRateLimiters();

    const app = createApp({
      getReadinessState: () => ({
        databaseConnected: true,
        migrationsCompleted: true,
        applicationReady: true,
        phase: 'ready',
      }),
    });
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    today = getIndiaBusinessDateString();

    cookieJar = new Map();
    originalFetch = globalThis.fetch;
    originalDocument = (globalThis as Record<string, unknown>).document;

    // Minimal browser shim so `frontend/src/services/api.ts` talks directly to our live test server
    (globalThis as Record<string, unknown>).document = {
      get cookie() {
        return Array.from(cookieJar.entries())
          .map(([k, v]) => `${k}=${v}`)
          .join('; ');
      },
    };

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl = typeof input === 'string' ? input : input.toString();
      const targetUrl = rawUrl.startsWith('http') ? rawUrl : `${baseUrl}${rawUrl}`;
      const headers = new Headers(init?.headers || {});
      headers.set('Origin', baseUrl);
      const serializedCookies = Array.from(cookieJar.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
      if (serializedCookies) {
        headers.set('Cookie', serializedCookies);
      }

      const res = await originalFetch(targetUrl, { ...init, headers });
      const setCookies =
        typeof (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie ===
        'function'
          ? (res.headers as unknown as { getSetCookie: () => string[] }).getSetCookie()
          : res.headers.get('set-cookie')
            ? [res.headers.get('set-cookie')!]
            : [];
      for (const sc of setCookies) {
        const pair = sc.split(';')[0];
        const eqIdx = pair.indexOf('=');
        if (eqIdx > 0) {
          const name = pair.slice(0, eqIdx).trim();
          const value = pair.slice(eqIdx + 1).trim();
          if (value === '') {
            cookieJar.delete(name);
          } else {
            cookieJar.set(name, value);
          }
        }
      }
      return res;
    }) as typeof globalThis.fetch;
  });

  after(async () => {
    globalThis.fetch = originalFetch;
    (globalThis as Record<string, unknown>).document = originalDocument;
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await closeDb();
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('5. Exercises all 14 api.insurance.* client methods end-to-end with real session cookies and CSRF', async () => {
    const { api } = await import('../frontend/src/services/api.ts');

    // Bootstrap anonymous CSRF token then register a fresh test user via real auth endpoint
    const csrfRes = await globalThis.fetch(`${baseUrl}/api/auth/csrf`, { method: 'GET' });
    assert.equal(csrfRes.status, 200);
    const csrfBody = (await csrfRes.json()) as { csrfToken: string };
    assert.ok(csrfBody.csrfToken, 'Expected anonymous csrfToken');

    const regRes = await globalThis.fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfBody.csrfToken,
      },
      body: JSON.stringify({
        name: 'Insurance UI Tester',
        email: 'insurance.step4@example.com',
        password: 'StrongPassword123!',
      }),
    });
    assert.equal(regRes.status, 201);
    assert.ok(cookieJar.get('pft_csrf'), 'Registration must issue CSRF cookie');

    // 1. Create Policy #1 (will get payments, amendment, renewal)
    const start1 = addCalendarDays(today, -30);
    const end1 = addCalendarDays(today, 20);
    const renewal1 = addCalendarDays(today, 10);

    const created1 = await api.insurance.createPolicy({
      policyName: 'Star Family Health Optima',
      provider: 'Star Health',
      policyNumber: 'SH-UI-1001',
      policyType: 'HEALTH',
      insuredMembers: 'Self, Spouse, Child',
      sumInsured: '1000000.00',
      premiumAmount: '18000.00',
      premiumFrequency: 'ANNUAL',
      startDate: start1,
      endDate: end1,
      renewalDate: renewal1,
      nomineeName: 'Ananya Verma',
      nomineeRelation: 'Spouse',
    });
    assert.equal(created1.policyNumber, 'SH-UI-1001');
    assert.equal(created1.termCount, 1);
    assert.equal(created1.terms[0].termNumber, 1);
    assert.equal(created1.isCurrentTermLocked, false);

    // 2. Dashboard KPIs reflect created policy
    const dash1 = await api.insurance.getDashboard(30);
    assert.equal(dash1.totalActivePolicies, 1);
    assert.equal(dash1.totalSumInsured, '1000000.00');
    assert.equal(dash1.upcomingRenewalsCount, 1);

    // 3. List Policies with search & filter
    const listed = await api.insurance.listPolicies({
      search: 'Star Family',
      policyType: 'HEALTH',
      status: 'ACTIVE',
      sortBy: 'renewalDate',
      sortOrder: 'asc',
    });
    assert.equal(listed.total, 1);
    assert.equal(listed.items[0].id, created1.id);

    // 4. Record Payment #1 with idempotency key + replay deduplication check
    const payKey1 = generateIdempotencyKey('pay');
    const payRes1 = await api.insurance.recordPayment(created1.id, {
      paymentDate: today,
      amountPaid: '18000.00',
      paymentMethod: 'UPI',
      referenceNumber: 'UPI-REF-STEP4-01',
      idempotencyKey: payKey1,
    });
    assert.equal(payRes1.deduplicated, false);
    assert.equal(payRes1.payment.amountPaid, '18000.00');

    const payReplay = await api.insurance.recordPayment(created1.id, {
      paymentDate: today,
      amountPaid: '18000.00',
      paymentMethod: 'UPI',
      referenceNumber: 'UPI-REF-STEP4-01',
      idempotencyKey: payKey1,
    });
    assert.equal(payReplay.deduplicated, true);
    assert.equal(payReplay.payment.id, payRes1.payment.id);

    // Legitimate second payment on same day & same amount with fresh key succeeds
    const payRes2 = await api.insurance.recordPayment(created1.id, {
      paymentDate: today,
      amountPaid: '18000.00',
      paymentMethod: 'UPI',
      idempotencyKey: generateIdempotencyKey('pay'),
    });
    assert.equal(payRes2.deduplicated, false);
    assert.notEqual(payRes2.payment.id, payRes1.payment.id);

    // 5. Update metadata after payment succeeds; direct financial update returns 409 TERM_LOCKED_AFTER_PAYMENTS
    const metaUpdated = await api.insurance.updatePolicy(created1.id, {
      notes: 'Updated hospital network note',
    });
    assert.equal(metaUpdated.notes, 'Updated hospital network note');
    assert.equal(metaUpdated.isCurrentTermLocked, true);

    await assert.rejects(
      () =>
        api.insurance.updatePolicy(created1.id, {
          sumInsured: '1200000.00',
        }),
      (err: any) => err?.status === 409 && err?.code === 'TERM_LOCKED_AFTER_PAYMENTS'
    );

    // 6. Amend Current Term succeeds with audit record
    const amended = await api.insurance.amendCurrentTerm(created1.id, {
      reason: 'Endorsement received to increase coverage sum insured',
      sumInsured: '1250000.00',
    });
    assert.equal(amended.policy.sumInsured, '1250000.00');
    assert.equal(amended.amendment.reason, 'Endorsement received to increase coverage sum insured');

    // 7. Renew Policy creates Term #2 and preserves Term #1 + replay returns deduplicated: true
    const renewKey = generateIdempotencyKey('renew');
    const renewStart = addCalendarDays(end1, 1);
    const renewEnd = addCalendarDays(renewStart, 364);
    const renewDeadline = addCalendarDays(renewEnd, -15);
    const renewed = await api.insurance.renewPolicy(created1.id, {
      startDate: renewStart,
      endDate: renewEnd,
      renewalDate: renewDeadline,
      sumInsured: '1500000.00',
      premiumAmount: '19500.00',
      premiumFrequency: 'ANNUAL',
      idempotencyKey: renewKey,
    });
    assert.equal(renewed.deduplicated, false);
    assert.equal(renewed.newTerm.termNumber, 2);
    assert.equal(renewed.renewalType, 'EARLY');

    const renewReplay = await api.insurance.renewPolicy(created1.id, {
      startDate: renewStart,
      endDate: renewEnd,
      renewalDate: renewDeadline,
      sumInsured: '1500000.00',
      premiumAmount: '19500.00',
      premiumFrequency: 'ANNUAL',
      idempotencyKey: renewKey,
    });
    assert.equal(renewReplay.deduplicated, true);
    assert.equal(renewReplay.policy.currentTermId, renewed.policy.currentTermId);

    // 8. Policy Detail returns complete terms (2), payments (2), and amendments (1)
    const detail = await api.insurance.getPolicyDetail(created1.id);
    assert.equal(detail.terms.length, 2);
    assert.equal(detail.payments.length, 2);
    assert.equal(detail.amendments.length, 1);

    // 9. List Policy Payments & All Payments
    const policyPayments = await api.insurance.listPolicyPayments(created1.id, { page: 1, limit: 10 });
    assert.equal(policyPayments.total, 2);

    const allPayments = await api.insurance.listPayments({
      policyId: created1.id,
      paymentMethod: 'UPI',
      page: 1,
      limit: 10,
    });
    assert.equal(allPayments.total, 2);

    // 10. Renewals endpoint works
    const renewalsData = await api.insurance.getRenewals(30);
    assert.equal(renewalsData.windowDays, 30);
    assert.ok(Array.isArray(renewalsData.upcomingRenewals));

    // 11. Archive & Restore
    const archived = await api.insurance.archivePolicy(created1.id);
    assert.equal(archived.status, 'ARCHIVED');
    assert.equal(archived.isActive, false);

    const restored = await api.insurance.restorePolicy(created1.id);
    assert.equal(restored.status, 'ACTIVE');
    assert.equal(restored.isActive, true);

    // 12. Unused Policy #2 can be permanently deleted and preserves envelope action/message
    const unused = await api.insurance.createPolicy({
      policyName: 'Draft Accidental Cover',
      provider: 'ICICI Lombard',
      policyNumber: 'IL-DRAFT-002',
      policyType: 'OTHER',
      insuredMembers: 'Self',
      sumInsured: '500000.00',
      premiumAmount: '1200.00',
      premiumFrequency: 'ANNUAL',
      startDate: today,
      endDate: addCalendarDays(today, 364),
      renewalDate: addCalendarDays(today, 350),
    });
    const deleteRes = await api.insurance.deletePolicy(unused.id, 'delete');
    assert.equal(deleteRes.action, 'DELETED');
    assert.equal(deleteRes.policy, null);
  });
});

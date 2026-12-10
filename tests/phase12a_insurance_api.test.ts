/**
 * Phase 12A — Step 3: Insurance Backend Service & API Verification Suite
 *
 * Executes live HTTP requests against the Express app backed by an isolated
 * temporary embedded PGlite instance (never touching user data in ./data/pgdata).
 *
 * Verifies:
 *  1. Auth, CSRF, UUID & Zod validation enforcement.
 *  2. Strict cross-user tenant isolation across every endpoint.
 *  3. Policy CRUD, atomic initial Term #1 creation, filtering, sorting & pagination.
 *  4. Post-payment term lock (409 TERM_LOCKED_AFTER_PAYMENTS) vs metadata edits &
 *     audited current-term amendment workflow.
 *  5. Explicit renewal workflow (contiguous, early, gap, reinstatement, overlap rejection,
 *     state guards, idempotency replay & conflict, zero auto-payment).
 *  6. Premium payments (same-day identical-amount allowed, idempotency replay/conflict,
 *     case/whitespace-insensitive reference uniqueness, historical term targeting,
 *     cross-policy term rejection, zero mutation of policy dates/renewal_date/status).
 *  7. Safe archive, exact archived_from_status restore, and guarded deletion.
 *  8. Dashboard & Renewals KPIs (Decimal.js annualization across all 5 frequencies,
 *     exact effectiveStatus/renewalStatus buckets, no Phase 12B pending-installment leakage).
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'phase12a_step3_insurance_api_jwt_secret_minimum_64_characters_long';
process.env.AUTH_COOKIE_SECURE = 'false';
process.env.AUTH_COOKIE_SAMESITE = 'lax';
process.env.ALLOW_BEARER_AUTH_FALLBACK = 'false';

import { closeDb, initDb } from '../backend/src/db/index.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { createApp } from '../backend/src/app.ts';
import { resetAllRateLimiters } from '../backend/src/middleware/rate-limit.middleware.ts';
import { getIndiaBusinessDateString } from '../backend/src/utils/validation.ts';
import {
  InsuranceService,
  computeAnnualizedPremium,
  computeEffectiveStatus,
  computeRenewalStatus,
} from '../backend/src/services/insurance.service.ts';

function addDaysIso(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map((n) => parseInt(n, 10));
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function getSetCookies(headers: Headers): string[] {
  return typeof (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie === 'function'
    ? (headers as unknown as { getSetCookie: () => string[] }).getSetCookie()
    : headers.get('set-cookie')
      ? [headers.get('set-cookie')!]
      : [];
}

interface AuthSession {
  userId: string;
  email: string;
  cookieHeader: string;
  csrfToken: string;
}

describe('Phase 12A — Step 3: Insurance Backend Service & API Suite', () => {
  let tmpDir: string;
  let server: http.Server;
  let baseUrl: string;
  let userA: AuthSession;
  let userB: AuthSession;
  let today: string;

  async function apiRequest(
    method: string,
    urlPath: string,
    options: {
      session?: AuthSession | null;
      body?: unknown;
      includeCsrf?: boolean;
      extraHeaders?: Record<string, string>;
    } = {}
  ): Promise<{ status: number; json: any; headers: Headers }> {
    const headers: Record<string, string> = {
      Origin: baseUrl,
      ...(options.extraHeaders || {}),
    };
    if (options.session) {
      headers.Cookie = options.session.cookieHeader;
      const shouldSendCsrf =
        options.includeCsrf !== undefined
          ? options.includeCsrf
          : !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase());
      if (shouldSendCsrf) {
        headers['X-CSRF-Token'] = options.session.csrfToken;
      }
    }
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json, headers: res.headers };
  }

  async function registerUser(emailPrefix: string, name: string): Promise<AuthSession> {
    // 1) Bootstrap anonymous CSRF cookie + token
    const csrfRes = await fetch(`${baseUrl}/api/auth/csrf`, { method: 'GET' });
    assert.equal(csrfRes.status, 200, 'Expected 200 from GET /api/auth/csrf');
    const csrfData = (await csrfRes.json()) as any;
    const anonCookies = getSetCookies(csrfRes.headers).map((c) => c.split(';')[0].trim());
    const anonCsrfToken = csrfData.csrfToken;
    assert.ok(anonCsrfToken, 'Expected anonymous csrfToken');

    // 2) Register user with anonymous CSRF cookie, header, and same-origin Origin header
    const email = `${emailPrefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}@example.com`;
    const res = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: anonCookies.join('; '),
        'X-CSRF-Token': anonCsrfToken,
      },
      body: JSON.stringify({
        name,
        email,
        password: 'StrongPassword#2026!',
      }),
    });
    assert.equal(res.status, 201, `Failed to register ${emailPrefix}`);
    const body = (await res.json()) as any;
    const payload = body.data ?? body;
    const cookies = getSetCookies(res.headers);
    const cookiePairs: string[] = [];
    let csrfCookieValue = '';

    for (const raw of cookies) {
      const pair = raw.split(';')[0].trim();
      const eqIdx = pair.indexOf('=');
      if (eqIdx > 0) {
        const k = pair.slice(0, eqIdx).trim();
        const v = pair.slice(eqIdx + 1).trim();
        cookiePairs.push(`${k}=${v}`);
        if (k === 'pft_csrf') {
          csrfCookieValue = decodeURIComponent(v);
        }
      }
    }

    const csrfToken = payload.csrfToken || csrfCookieValue;
    assert.ok(csrfToken, 'Expected CSRF token from register response');
    assert.ok(cookiePairs.length >= 1, 'Expected session cookie from register response');

    return {
      userId: payload.user.id,
      email,
      cookieHeader: cookiePairs.join('; '),
      csrfToken,
    };
  }

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-phase12a-api-'));
    await closeDb();
    await initDb({ dataDir: tmpDir });
    await runMigrations();
    resetAllRateLimiters();

    today = getIndiaBusinessDateString();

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

    userA = await registerUser('ins_user_a', 'Insurance User A');
    userB = await registerUser('ins_user_b', 'Insurance User B');
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await closeDb();
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // ==========================================================================
  // SUITE 1: Pure Calculation Helpers & Auth / CSRF / Validation
  // ==========================================================================
  describe('Suite 1 — Auth, CSRF, Validation & Pure Domain Helpers', () => {
    it('computes annualized premium, effective status, and renewal status accurately', () => {
      assert.equal(computeAnnualizedPremium('1000.50', 'MONTHLY').toFixed(2), '12006.00');
      assert.equal(computeAnnualizedPremium('2500.25', 'QUARTERLY').toFixed(2), '10001.00');
      assert.equal(computeAnnualizedPremium('6000.00', 'HALF_YEARLY').toFixed(2), '12000.00');
      assert.equal(computeAnnualizedPremium('15000.00', 'ANNUAL').toFixed(2), '15000.00');
      assert.equal(computeAnnualizedPremium('250000.00', 'SINGLE').toFixed(2), '0.00');

      assert.equal(computeEffectiveStatus('ACTIVE', true, '2026-01-01', '2026-06-01'), 'EXPIRED');
      assert.equal(computeEffectiveStatus('ACTIVE', true, '2026-06-01', '2026-06-01'), 'ACTIVE');
      assert.equal(computeEffectiveStatus('LAPSED', true, '2025-01-01', '2026-06-01'), 'LAPSED');
      assert.equal(computeEffectiveStatus('CANCELLED', true, '2025-01-01', '2026-06-01'), 'CANCELLED');
      assert.equal(computeEffectiveStatus('ARCHIVED', false, '2025-01-01', '2026-06-01'), 'ARCHIVED');

      assert.equal(
        computeRenewalStatus('ACTIVE', '2026-06-20', '2026-06-30', '2026-06-01', 30),
        'UPCOMING'
      );
      assert.equal(
        computeRenewalStatus('ACTIVE', '2026-05-25', '2026-06-15', '2026-06-01', 30),
        'RENEWAL_OVERDUE'
      );
      assert.equal(
        computeRenewalStatus('ACTIVE', '2026-08-01', '2026-08-15', '2026-06-01', 30),
        'CURRENT'
      );
      assert.equal(
        computeRenewalStatus('EXPIRED', '2026-05-01', '2026-05-15', '2026-06-01', 30),
        'EXPIRED'
      );
      assert.equal(
        computeRenewalStatus('CANCELLED', '2026-06-10', '2026-06-20', '2026-06-01', 30),
        'NOT_APPLICABLE'
      );
    });

    it('rejects unauthenticated requests with 401 and missing-CSRF mutations with 403', async () => {
      const unauthDash = await apiRequest('GET', '/api/insurance/dashboard');
      assert.equal(unauthDash.status, 401);

      const unauthCreate = await apiRequest('POST', '/api/insurance/policies', {
        body: { policyName: 'No Auth' },
      });
      assert.equal(unauthCreate.status, 401);

      // Authenticated GET works without CSRF header
      const authGet = await apiRequest('GET', '/api/insurance/policies', {
        session: userA,
        includeCsrf: false,
      });
      assert.equal(authGet.status, 200);
      assert.equal(authGet.json.success, true);

      // Authenticated POST without CSRF fails with 403 CSRF_INVALID
      const missingCsrf = await apiRequest('POST', '/api/insurance/policies', {
        session: userA,
        includeCsrf: false,
        body: {
          policyName: 'Missing CSRF Policy',
          provider: 'HDFC ERGO',
          policyNumber: 'CSRF-001',
          policyType: 'HEALTH',
          sumInsured: '500000',
          premiumAmount: '15000',
          premiumFrequency: 'ANNUAL',
          startDate: today,
          endDate: addDaysIso(today, 364),
          renewalDate: addDaysIso(today, 350),
        },
      });
      assert.equal(missingCsrf.status, 403);
      assert.equal(missingCsrf.json.code, 'CSRF_INVALID');
    });

    it('validates UUID params, manual statuses, date ranges, and money precision', async () => {
      const badUuid = await apiRequest('GET', '/api/insurance/policies/not-a-valid-uuid', {
        session: userA,
      });
      assert.equal(badUuid.status, 400);
      assert.equal(badUuid.json.code, 'INVALID_POLICY_ID');

      // Manual EXPIRED status must be rejected
      const manualExpired = await apiRequest('POST', '/api/insurance/policies', {
        session: userA,
        body: {
          policyName: 'Invalid Manual Status',
          provider: 'LIC',
          policyNumber: 'VAL-001',
          policyType: 'TERM',
          sumInsured: '1000000',
          premiumAmount: '12000',
          premiumFrequency: 'ANNUAL',
          startDate: today,
          endDate: addDaysIso(today, 364),
          renewalDate: addDaysIso(today, 350),
          status: 'EXPIRED',
        },
      });
      assert.equal(manualExpired.status, 400);
      assert.match(String(manualExpired.json.error), /EXPIRED/i);

      // End date before start date rejected
      const badDates = await apiRequest('POST', '/api/insurance/policies', {
        session: userA,
        body: {
          policyName: 'Bad Dates',
          provider: 'LIC',
          policyNumber: 'VAL-002',
          policyType: 'TERM',
          sumInsured: '1000000',
          premiumAmount: '12000',
          premiumFrequency: 'ANNUAL',
          startDate: '2026-05-10',
          endDate: '2026-05-01',
          renewalDate: '2026-05-10',
        },
      });
      assert.equal(badDates.status, 400);

      // More than 2 decimal places rejected
      const badMoney = await apiRequest('POST', '/api/insurance/policies', {
        session: userA,
        body: {
          policyName: 'Bad Money',
          provider: 'LIC',
          policyNumber: 'VAL-003',
          policyType: 'TERM',
          sumInsured: '1000000',
          premiumAmount: '12000.123',
          premiumFrequency: 'ANNUAL',
          startDate: today,
          endDate: addDaysIso(today, 364),
          renewalDate: addDaysIso(today, 350),
        },
      });
      assert.equal(badMoney.status, 400);
    });
  });

  // ==========================================================================
  // SUITE 2: Policy CRUD, Term Lock, Amendments & Cross-User Isolation
  // ==========================================================================
  describe('Suite 2 — Policy CRUD, Term Lock, Amendments & Tenant Isolation', () => {
    let policyAId: string;
    let term1Id: string;

    it('creates a policy atomically with Term #1 and enforces per-user duplicate policyNumber', async () => {
      const startDate = addDaysIso(today, -60);
      const endDate = addDaysIso(today, 304);
      const renewalDate = addDaysIso(today, 290);

      const res = await apiRequest('POST', '/api/insurance/policies', {
        session: userA,
        body: {
          policyName: 'Family Health Shield',
          provider: 'HDFC ERGO',
          policyNumber: 'HE-2026-1001',
          policyType: 'HEALTH',
          insuredMembers: 'Self, Spouse',
          sumInsured: '1000000',
          premiumAmount: '24000.50',
          premiumFrequency: 'ANNUAL',
          startDate,
          endDate,
          renewalDate,
          nomineeName: 'Priya Sharma',
          nomineeRelation: 'Spouse',
          notes: 'Initial family floater',
        },
      });

      assert.equal(res.status, 201);
      assert.equal(res.json.success, true);
      const detail = res.json.data;
      policyAId = detail.id;
      assert.ok(detail.currentTermId);
      assert.equal(detail.terms.length, 1);
      term1Id = detail.terms[0].id;
      assert.equal(detail.currentTermId, term1Id);
      assert.equal(detail.terms[0].termNumber, 1);
      assert.equal(detail.terms[0].termStatus, 'ACTIVE');
      assert.equal(detail.sumInsured, '1000000.00');
      assert.equal(detail.premiumAmount, '24000.50');
      assert.equal(detail.annualizedPremium, '24000.50');
      assert.equal(detail.effectiveStatus, 'ACTIVE');
      assert.equal(detail.isCurrentTermLocked, false);

      // Duplicate active policyNumber for User A -> 409
      const dupRes = await apiRequest('POST', '/api/insurance/policies', {
        session: userA,
        body: {
          policyName: 'Duplicate Number Test',
          provider: 'HDFC ERGO',
          policyNumber: 'HE-2026-1001',
          policyType: 'HEALTH',
          sumInsured: '500000',
          premiumAmount: '12000',
          premiumFrequency: 'ANNUAL',
          startDate,
          endDate,
          renewalDate,
        },
      });
      assert.equal(dupRes.status, 409);
      assert.equal(dupRes.json.code, 'DUPLICATE_POLICY_NUMBER');

      // Same policyNumber for User B -> 201 (isolated per user)
      const userBSameNum = await apiRequest('POST', '/api/insurance/policies', {
        session: userB,
        body: {
          policyName: 'User B Health',
          provider: 'HDFC ERGO',
          policyNumber: 'HE-2026-1001',
          policyType: 'HEALTH',
          sumInsured: '500000',
          premiumAmount: '12000',
          premiumFrequency: 'ANNUAL',
          startDate,
          endDate,
          renewalDate,
        },
      });
      assert.equal(userBSameNum.status, 201);
    });

    it('enforces strict cross-user tenant isolation on every policy endpoint', async () => {
      const checks = await Promise.all([
        apiRequest('GET', `/api/insurance/policies/${policyAId}`, { session: userB }),
        apiRequest('PATCH', `/api/insurance/policies/${policyAId}`, {
          session: userB,
          body: { notes: 'Unauthorized edit' },
        }),
        apiRequest('POST', `/api/insurance/policies/${policyAId}/terms/amend`, {
          session: userB,
          body: { reason: 'Unauthorized amendment attempt', sumInsured: '2000000' },
        }),
        apiRequest('POST', `/api/insurance/policies/${policyAId}/renew`, {
          session: userB,
          body: {
            startDate: addDaysIso(today, 305),
            endDate: addDaysIso(today, 669),
            renewalDate: addDaysIso(today, 655),
          },
        }),
        apiRequest('GET', `/api/insurance/policies/${policyAId}/payments`, { session: userB }),
        apiRequest('POST', `/api/insurance/policies/${policyAId}/payments`, {
          session: userB,
          body: {
            paymentDate: today,
            amountPaid: '5000',
            paymentMethod: 'UPI',
          },
        }),
        apiRequest('POST', `/api/insurance/policies/${policyAId}/archive`, { session: userB }),
        apiRequest('POST', `/api/insurance/policies/${policyAId}/restore`, { session: userB }),
        apiRequest('DELETE', `/api/insurance/policies/${policyAId}?mode=delete`, {
          session: userB,
        }),
      ]);

      for (const res of checks) {
        assert.equal(res.status, 404, `Expected 404 for cross-user request, got ${res.status}`);
        assert.equal(res.json.code, 'POLICY_NOT_FOUND');
      }
    });

    it('allows PATCH of protected term fields before any payment, then locks them after payment', async () => {
      // Pre-payment PATCH of protected field succeeds and mirrors into Term #1
      const prePatch = await apiRequest('PATCH', `/api/insurance/policies/${policyAId}`, {
        session: userA,
        body: {
          sumInsured: '1200000',
          premiumAmount: '25000',
          nomineeContact: '+91-9876543210',
        },
      });
      assert.equal(prePatch.status, 200);
      assert.equal(prePatch.json.data.sumInsured, '1200000.00');
      assert.equal(prePatch.json.data.premiumAmount, '25000.00');
      assert.equal(prePatch.json.data.nomineeContact, '+91-9876543210');

      // Record a premium payment on Term #1
      const payRes = await apiRequest('POST', `/api/insurance/policies/${policyAId}/payments`, {
        session: userA,
        body: {
          paymentDate: today,
          amountPaid: '25000',
          paymentMethod: 'UPI',
          referenceNumber: 'UTR-2026-ALPHA-01',
        },
      });
      assert.equal(payRes.status, 201);
      assert.equal(payRes.json.deduplicated, false);

      // Verify policy is now locked for direct PATCH on protected fields
      const detailAfterPay = await apiRequest('GET', `/api/insurance/policies/${policyAId}`, {
        session: userA,
      });
      assert.equal(detailAfterPay.status, 200);
      assert.equal(detailAfterPay.json.data.isCurrentTermLocked, true);
      assert.equal(detailAfterPay.json.data.currentTermPaymentCount, 1);

      // Metadata-only PATCH still succeeds
      const metaPatch = await apiRequest('PATCH', `/api/insurance/policies/${policyAId}`, {
        session: userA,
        body: {
          notes: 'Updated notes after payment',
          nomineeName: 'Priya S.',
        },
      });
      assert.equal(metaPatch.status, 200);
      assert.equal(metaPatch.json.data.notes, 'Updated notes after payment');

      // Protected field PATCH fails with 409 TERM_LOCKED_AFTER_PAYMENTS
      const lockedPatch = await apiRequest('PATCH', `/api/insurance/policies/${policyAId}`, {
        session: userA,
        body: {
          sumInsured: '1500000',
        },
      });
      assert.equal(lockedPatch.status, 409);
      assert.equal(lockedPatch.json.code, 'TERM_LOCKED_AFTER_PAYMENTS');
    });

    it('supports explicit audited current-term amendment with reason validation', async () => {
      // Short reason rejected
      const badReason = await apiRequest(
        'POST',
        `/api/insurance/policies/${policyAId}/terms/amend`,
        {
          session: userA,
          body: { reason: 'fix', sumInsured: '1500000' },
        }
      );
      assert.equal(badReason.status, 400);

      // No-op amendment rejected
      const noOp = await apiRequest(
        'POST',
        `/api/insurance/policies/${policyAId}/terms/amend`,
        {
          session: userA,
          body: { reason: 'No actual change test', sumInsured: '1200000.00' },
        }
      );
      assert.equal(noOp.status, 400);
      assert.equal(noOp.json.code, 'NO_TERM_CHANGES');

      // Valid audited amendment succeeds
      const amendRes = await apiRequest(
        'POST',
        `/api/insurance/policies/${policyAId}/terms/amend`,
        {
          session: userA,
          body: {
            reason: 'Mid-term sum insured endorsement rider added by insurer',
            sumInsured: '1500000',
            premiumAmount: '27500',
          },
        }
      );
      assert.equal(amendRes.status, 200);
      assert.equal(amendRes.json.data.policy.sumInsured, '1500000.00');
      assert.equal(amendRes.json.data.policy.premiumAmount, '27500.00');
      assert.equal(amendRes.json.data.term.id, term1Id);
      assert.equal(amendRes.json.data.amendment.previousValues.sumInsured, '1200000.00');
      assert.equal(amendRes.json.data.amendment.newValues.sumInsured, '1500000.00');
      assert.equal(amendRes.json.data.policy.amendmentCount, 1);

      // Verify detail includes the audit row
      const detail = await apiRequest('GET', `/api/insurance/policies/${policyAId}`, {
        session: userA,
      });
      assert.equal(detail.status, 200);
      assert.equal(detail.json.data.amendments.length, 1);
      assert.equal(
        detail.json.data.amendments[0].reason,
        'Mid-term sum insured endorsement rider added by insurer'
      );
    });
  });

  // ==========================================================================
  // SUITE 3: Explicit Renewal Workflow (Contiguous, Early, Gap, Reinstatement, Idempotency)
  // ==========================================================================
  describe('Suite 3 — Explicit Renewal Workflow & Non-Overlap Protection', () => {
    let renewPolicyId: string;
    let term1Id: string;
    let term1EndDate: string;

    it('rejects overlapping renewals, executes early contiguous renewal, and preserves Term #1', async () => {
      const startDate = addDaysIso(today, -30);
      term1EndDate = addDaysIso(today, 334);
      const renewalDate = addDaysIso(today, 320);

      const created = await apiRequest('POST', '/api/insurance/policies', {
        session: userA,
        body: {
          policyName: 'Comprehensive Motor Cover',
          provider: 'ICICI Lombard',
          policyNumber: 'VEH-2026-2001',
          policyType: 'VEHICLE',
          sumInsured: '800000',
          premiumAmount: '18000',
          premiumFrequency: 'ANNUAL',
          startDate,
          endDate: term1EndDate,
          renewalDate,
        },
      });
      assert.equal(created.status, 201);
      renewPolicyId = created.json.data.id;
      term1Id = created.json.data.currentTermId;

      // Overlapping renewal (newStartDate === term1EndDate) -> 409 RENEWAL_DATE_OVERLAP
      const overlapRes = await apiRequest('POST', `/api/insurance/policies/${renewPolicyId}/renew`, {
        session: userA,
        body: {
          startDate: term1EndDate,
          endDate: addDaysIso(term1EndDate, 364),
          renewalDate: addDaysIso(term1EndDate, 350),
        },
      });
      assert.equal(overlapRes.status, 409);
      assert.equal(overlapRes.json.code, 'RENEWAL_DATE_OVERLAP');

      // Early contiguous renewal (startDate = term1EndDate + 1 day) with Idempotency-Key header
      const term2Start = addDaysIso(term1EndDate, 1);
      const term2End = addDaysIso(term2Start, 364);
      const term2Renewal = addDaysIso(term2End, -14);

      const renewRes = await apiRequest('POST', `/api/insurance/policies/${renewPolicyId}/renew`, {
        session: userA,
        extraHeaders: { 'Idempotency-Key': 'renew-veh-term2-key' },
        body: {
          startDate: term2Start,
          endDate: term2End,
          renewalDate: term2Renewal,
          sumInsured: '720000',
          premiumAmount: '16500',
          notes: 'Early renewal with NCB discount',
        },
      });
      assert.equal(renewRes.status, 201);
      assert.equal(renewRes.json.deduplicated, false);
      assert.equal(renewRes.json.data.renewalType, 'EARLY');
      assert.equal(renewRes.json.data.gapDays, 0);
      assert.equal(renewRes.json.data.newTerm.termNumber, 2);
      assert.equal(renewRes.json.data.previousTerm.id, term1Id);
      assert.equal(renewRes.json.data.previousTerm.termStatus, 'RENEWED');
      assert.equal(renewRes.json.data.previousTerm.endDate, term1EndDate);
      assert.equal(renewRes.json.data.policy.paymentCount, 0, 'Renewal must never auto-create payment');

      // Idempotent replay -> 200 deduplicated: true
      const replayRes = await apiRequest('POST', `/api/insurance/policies/${renewPolicyId}/renew`, {
        session: userA,
        body: {
          startDate: term2Start,
          endDate: term2End,
          renewalDate: term2Renewal,
          sumInsured: '720000',
          premiumAmount: '16500',
          notes: 'Early renewal with NCB discount',
          idempotencyKey: 'renew-veh-term2-key',
        },
      });
      assert.equal(replayRes.status, 200);
      assert.equal(replayRes.json.deduplicated, true);
      assert.equal(replayRes.json.data.newTerm.id, renewRes.json.data.newTerm.id);

      // Idempotency conflict (same key, different premium) -> 409 IDEMPOTENCY_KEY_CONFLICT
      const conflictRes = await apiRequest(
        'POST',
        `/api/insurance/policies/${renewPolicyId}/renew`,
        {
          session: userA,
          body: {
            startDate: term2Start,
            endDate: term2End,
            renewalDate: term2Renewal,
            sumInsured: '720000',
            premiumAmount: '19999',
            idempotencyKey: 'renew-veh-term2-key',
          },
        }
      );
      assert.equal(conflictRes.status, 409);
      assert.equal(conflictRes.json.code, 'IDEMPOTENCY_KEY_CONFLICT');

      // Amending Term #2 so its startDate overlaps Term #1 must fail with 409 TERM_DATE_OVERLAP
      const badAmend = await apiRequest(
        'POST',
        `/api/insurance/policies/${renewPolicyId}/terms/amend`,
        {
          session: userA,
          body: {
            reason: 'Attempting to push Term 2 start into Term 1 range',
            startDate: term1EndDate,
          },
        }
      );
      assert.equal(badAmend.status, 409);
      assert.equal(badAmend.json.code, 'TERM_DATE_OVERLAP');
    });

    it('handles gap renewal, lapsed reinstatement guard, and cancelled policy rejection', async () => {
      // Create an expired/lapsed policy in the past
      const oldStart = addDaysIso(today, -450);
      const oldEnd = addDaysIso(today, -86);
      const oldRenewal = addDaysIso(today, -100);

      const lapsedCreate = await apiRequest('POST', '/api/insurance/policies', {
        session: userA,
        body: {
          policyName: 'Lapsed Home Policy',
          provider: 'Bajaj Allianz',
          policyNumber: 'HOME-2025-3001',
          policyType: 'HOME',
          sumInsured: '2500000',
          premiumAmount: '9000',
          premiumFrequency: 'ANNUAL',
          startDate: oldStart,
          endDate: oldEnd,
          renewalDate: oldRenewal,
          status: 'LAPSED',
        },
      });
      assert.equal(lapsedCreate.status, 201);
      const lapsedId = lapsedCreate.json.data.id;

      // Renewing a LAPSED policy without reinstateLapsed: true -> 409 INVALID_RENEWAL_STATE
      const blockedRenew = await apiRequest('POST', `/api/insurance/policies/${lapsedId}/renew`, {
        session: userA,
        body: {
          startDate: today,
          endDate: addDaysIso(today, 364),
          renewalDate: addDaysIso(today, 350),
        },
      });
      assert.equal(blockedRenew.status, 409);
      assert.equal(blockedRenew.json.code, 'INVALID_RENEWAL_STATE');

      // Renewing with reinstateLapsed: true -> 201, REINSTATEMENT, gapDays = 85, status -> ACTIVE
      const reinstateRes = await apiRequest('POST', `/api/insurance/policies/${lapsedId}/renew`, {
        session: userA,
        body: {
          startDate: today,
          endDate: addDaysIso(today, 364),
          renewalDate: addDaysIso(today, 350),
          reinstateLapsed: true,
        },
      });
      assert.equal(reinstateRes.status, 201);
      assert.equal(reinstateRes.json.data.renewalType, 'REINSTATEMENT');
      assert.equal(reinstateRes.json.data.gapDays, 85);
      assert.equal(reinstateRes.json.data.policy.status, 'ACTIVE');
      assert.equal(reinstateRes.json.data.policy.effectiveStatus, 'ACTIVE');

      // Gap renewal on Term 3 (10-day gap after Term 2 end)
      const term2End = addDaysIso(today, 364);
      const term3Start = addDaysIso(term2End, 11);
      const gapRenew = await apiRequest('POST', `/api/insurance/policies/${lapsedId}/renew`, {
        session: userA,
        body: {
          startDate: term3Start,
          endDate: addDaysIso(term3Start, 364),
          renewalDate: addDaysIso(term3Start, 350),
        },
      });
      assert.equal(gapRenew.status, 201);
      assert.equal(gapRenew.json.data.renewalType, 'GAP');
      assert.equal(gapRenew.json.data.gapDays, 10);

      // Cancelled policy cannot be renewed
      const cancelPatch = await apiRequest('PATCH', `/api/insurance/policies/${lapsedId}`, {
        session: userA,
        body: { status: 'CANCELLED' },
      });
      assert.equal(cancelPatch.status, 200);

      const cancelledRenew = await apiRequest(
        'POST',
        `/api/insurance/policies/${lapsedId}/renew`,
        {
          session: userA,
          body: {
            startDate: addDaysIso(term3Start, 365),
            endDate: addDaysIso(term3Start, 729),
            renewalDate: addDaysIso(term3Start, 715),
          },
        }
      );
      assert.equal(cancelledRenew.status, 409);
      assert.equal(cancelledRenew.json.code, 'INVALID_RENEWAL_STATE');
    });

    it('returns accurate previousTerm paymentCount and totalPaidAmount on fresh renewal and idempotent replay (M-3)', async () => {
      const startDate = addDaysIso(today, -60);
      const endDate = addDaysIso(today, 304);
      const renewalDate = addDaysIso(today, 290);

      const created = await apiRequest('POST', '/api/insurance/policies', {
        session: userA,
        body: {
          policyName: 'Renewal Aggregate Health Plan',
          provider: 'Care Health',
          policyNumber: 'M3-AGG-2026-01',
          policyType: 'HEALTH',
          sumInsured: '1000000',
          premiumAmount: '15000.75',
          premiumFrequency: 'ANNUAL',
          startDate,
          endDate,
          renewalDate,
        },
      });
      assert.equal(created.status, 201);
      const polId = created.json.data.id;
      const t1Id = created.json.data.currentTermId;

      // Record two payments on Term #1
      const p1 = await apiRequest('POST', `/api/insurance/policies/${polId}/payments`, {
        session: userA,
        body: {
          paymentDate: addDaysIso(today, -50),
          amountPaid: '12000.50',
          paymentMethod: 'UPI',
          referenceNumber: 'M3-PAY-001',
        },
      });
      assert.equal(p1.status, 201);

      const p2 = await apiRequest('POST', `/api/insurance/policies/${polId}/payments`, {
        session: userA,
        body: {
          paymentDate: addDaysIso(today, -20),
          amountPaid: '3000.25',
          paymentMethod: 'NET_BANKING',
          referenceNumber: 'M3-PAY-002',
        },
      });
      assert.equal(p2.status, 201);

      const t2Start = addDaysIso(endDate, 1);
      const t2End = addDaysIso(t2Start, 364);
      const t2Renewal = addDaysIso(t2End, -15);
      const renewKey = 'renew-m3-agg-idempotency-key';

      // Fresh renewal
      const renewRes = await apiRequest('POST', `/api/insurance/policies/${polId}/renew`, {
        session: userA,
        extraHeaders: { 'Idempotency-Key': renewKey },
        body: {
          startDate: t2Start,
          endDate: t2End,
          renewalDate: t2Renewal,
          sumInsured: '1200000',
          premiumAmount: '16500.00',
        },
      });
      assert.equal(renewRes.status, 201);
      assert.equal(renewRes.json.deduplicated, false);
      assert.equal(renewRes.json.data.previousTerm.id, t1Id);
      assert.equal(renewRes.json.data.previousTerm.paymentCount, 2);
      assert.equal(renewRes.json.data.previousTerm.totalPaidAmount, '15000.75');
      assert.equal(renewRes.json.data.newTerm.paymentCount, 0);
      assert.equal(renewRes.json.data.newTerm.totalPaidAmount, '0.00');

      // Idempotent replay with identical key returns identical previousTerm aggregates
      const replayRes = await apiRequest('POST', `/api/insurance/policies/${polId}/renew`, {
        session: userA,
        extraHeaders: { 'Idempotency-Key': renewKey },
        body: {
          startDate: t2Start,
          endDate: t2End,
          renewalDate: t2Renewal,
          sumInsured: '1200000',
          premiumAmount: '16500.00',
        },
      });
      assert.equal(replayRes.status, 200);
      assert.equal(replayRes.json.deduplicated, true);
      assert.equal(replayRes.json.data.previousTerm.id, t1Id);
      assert.equal(replayRes.json.data.previousTerm.paymentCount, 2);
      assert.equal(replayRes.json.data.previousTerm.totalPaidAmount, '15000.75');
      assert.equal(replayRes.json.data.newTerm.id, renewRes.json.data.newTerm.id);

      // Cross-check against policy detail endpoint for identical aggregation semantics
      const detailRes = await apiRequest('GET', `/api/insurance/policies/${polId}`, {
        session: userA,
      });
      assert.equal(detailRes.status, 200);
      const detailTerm1 = detailRes.json.data.terms.find((t: any) => t.id === t1Id);
      assert.equal(detailTerm1.paymentCount, 2);
      assert.equal(detailTerm1.totalPaidAmount, '15000.75');
    });
  });

  // ==========================================================================
  // SUITE 4: Premium Payments — Legitimate Duplicates, Idempotency & References
  // ==========================================================================
  describe('Suite 4 — Premium Payments, Idempotency & Duplicate Reference Rules', () => {
    it('allows same-day identical payments, enforces idempotency/reference uniqueness, and never mutates policy dates', async () => {
      const startDate = addDaysIso(today, -40);
      const endDate = addDaysIso(today, 324);
      const renewalDate = addDaysIso(today, 310);

      const created = await apiRequest('POST', '/api/insurance/policies', {
        session: userA,
        body: {
          policyName: 'Monthly Term Protection',
          provider: 'Max Life',
          policyNumber: 'TERM-2026-4001',
          policyType: 'TERM',
          sumInsured: '10000000',
          premiumAmount: '2500',
          premiumFrequency: 'MONTHLY',
          startDate,
          endDate,
          renewalDate,
        },
      });
      assert.equal(created.status, 201);
      const policyId = created.json.data.id;
      const term1Id = created.json.data.currentTermId;

      // Second unrelated policy to verify cross-policy term rejection
      const otherPol = await apiRequest('POST', '/api/insurance/policies', {
        session: userA,
        body: {
          policyName: 'Other Term Policy',
          provider: 'SBI Life',
          policyNumber: 'TERM-2026-4002',
          policyType: 'TERM',
          sumInsured: '5000000',
          premiumAmount: '1500',
          premiumFrequency: 'MONTHLY',
          startDate,
          endDate,
          renewalDate,
        },
      });
      assert.equal(otherPol.status, 201);
      const otherTermId = otherPol.json.data.currentTermId;

      // Legitimate Payment #1 on today for 2500.00
      const pay1 = await apiRequest('POST', `/api/insurance/policies/${policyId}/payments`, {
        session: userA,
        body: {
          paymentDate: today,
          amountPaid: '2500',
          paymentMethod: 'AUTO_DEBIT',
          referenceNumber: 'TXN-REF-9001',
          idempotencyKey: 'pay-term-1',
        },
      });
      assert.equal(pay1.status, 201);
      assert.equal(pay1.json.deduplicated, false);

      // Legitimate Payment #2 on SAME date, SAME amount (different reference & key) -> MUST SUCCEED
      const pay2 = await apiRequest('POST', `/api/insurance/policies/${policyId}/payments`, {
        session: userA,
        body: {
          paymentDate: today,
          amountPaid: '2500',
          paymentMethod: 'AUTO_DEBIT',
          referenceNumber: 'TXN-REF-9002',
          idempotencyKey: 'pay-term-2',
        },
      });
      assert.equal(pay2.status, 201);
      assert.notEqual(pay2.json.data.id, pay1.json.data.id);

      // Legitimate Payment #3 on SAME date, SAME amount with NULL reference -> MUST SUCCEED
      const pay3 = await apiRequest('POST', `/api/insurance/policies/${policyId}/payments`, {
        session: userA,
        body: {
          paymentDate: today,
          amountPaid: '2500',
          paymentMethod: 'CASH',
        },
      });
      assert.equal(pay3.status, 201);

      // Idempotent replay of Payment #1 -> 200 deduplicated: true
      const pay1Replay = await apiRequest('POST', `/api/insurance/policies/${policyId}/payments`, {
        session: userA,
        body: {
          paymentDate: today,
          amountPaid: '2500.00',
          paymentMethod: 'AUTO_DEBIT',
          referenceNumber: 'TXN-REF-9001',
          idempotencyKey: 'pay-term-1',
        },
      });
      assert.equal(pay1Replay.status, 200);
      assert.equal(pay1Replay.json.deduplicated, true);
      assert.equal(pay1Replay.json.data.id, pay1.json.data.id);

      // Idempotency payload conflict -> 409 IDEMPOTENCY_KEY_CONFLICT
      const pay1Conflict = await apiRequest(
        'POST',
        `/api/insurance/policies/${policyId}/payments`,
        {
          session: userA,
          body: {
            paymentDate: today,
            amountPaid: '3000',
            paymentMethod: 'AUTO_DEBIT',
            referenceNumber: 'TXN-REF-9001',
            idempotencyKey: 'pay-term-1',
          },
        }
      );
      assert.equal(pay1Conflict.status, 409);
      assert.equal(pay1Conflict.json.code, 'IDEMPOTENCY_KEY_CONFLICT');

      // Duplicate non-empty reference (case & whitespace insensitive) -> 409 DUPLICATE_PAYMENT_REFERENCE
      const dupRef = await apiRequest('POST', `/api/insurance/policies/${policyId}/payments`, {
        session: userA,
        body: {
          paymentDate: today,
          amountPaid: '2500',
          paymentMethod: 'UPI',
          referenceNumber: '  txn-ref-9001  ',
        },
      });
      assert.equal(dupRef.status, 409);
      assert.equal(dupRef.json.code, 'DUPLICATE_PAYMENT_REFERENCE');

      // Cross-policy policyTermId rejected with 404 TERM_NOT_FOUND
      const wrongTerm = await apiRequest('POST', `/api/insurance/policies/${policyId}/payments`, {
        session: userA,
        body: {
          paymentDate: today,
          amountPaid: '2500',
          paymentMethod: 'UPI',
          policyTermId: otherTermId,
        },
      });
      assert.equal(wrongTerm.status, 404);
      assert.equal(wrongTerm.json.code, 'TERM_NOT_FOUND');

      // Verify policy dates & status were NEVER mutated by payments
      const afterPay = await apiRequest('GET', `/api/insurance/policies/${policyId}`, {
        session: userA,
      });
      assert.equal(afterPay.status, 200);
      assert.equal(afterPay.json.data.startDate, startDate);
      assert.equal(afterPay.json.data.endDate, endDate);
      assert.equal(afterPay.json.data.renewalDate, renewalDate);
      assert.equal(afterPay.json.data.status, 'ACTIVE');
      assert.equal(afterPay.json.data.paymentCount, 3);
      assert.equal(afterPay.json.data.totalPaidAmount, '7500.00');

      // Renew to Term #2, then record a backdated payment explicitly on historical Term #1
      const renewRes = await apiRequest('POST', `/api/insurance/policies/${policyId}/renew`, {
        session: userA,
        body: {
          startDate: addDaysIso(endDate, 1),
          endDate: addDaysIso(endDate, 365),
          renewalDate: addDaysIso(endDate, 350),
        },
      });
      assert.equal(renewRes.status, 201);

      const histPay = await apiRequest('POST', `/api/insurance/policies/${policyId}/payments`, {
        session: userA,
        body: {
          paymentDate: addDaysIso(today, -10),
          amountPaid: '2500',
          paymentMethod: 'NET_BANKING',
          policyTermId: term1Id,
          referenceNumber: 'HIST-TERM1-PAY',
        },
      });
      assert.equal(histPay.status, 201);
      assert.equal(histPay.json.data.policyTermId, term1Id);

      // Policy-scoped payment list with filter
      const polPayments = await apiRequest(
        'GET',
        `/api/insurance/policies/${policyId}/payments?paymentMethod=NET_BANKING`,
        { session: userA }
      );
      assert.equal(polPayments.status, 200);
      assert.equal(polPayments.json.data.total, 1);
      assert.equal(polPayments.json.data.items[0].referenceNumber, 'HIST-TERM1-PAY');
    });
  });

  // ==========================================================================
  // SUITE 5: Safe Archive, Exact Restore & Guarded Delete
  // ==========================================================================
  describe('Suite 5 — Archive, Restore (archived_from_status) & Safe Delete', () => {
    it('preserves archived_from_status on restore and blocks hard delete when history exists', async () => {
      const startDate = addDaysIso(today, -20);
      const endDate = addDaysIso(today, 344);
      const renewalDate = addDaysIso(today, 330);

      // 1) Policy with payment history (LAPSED -> ARCHIVED -> restored to LAPSED)
      const histPol = await apiRequest('POST', '/api/insurance/policies', {
        session: userA,
        body: {
          policyName: 'Archive Restore Test',
          provider: 'Star Health',
          policyNumber: 'ARC-2026-5001',
          policyType: 'HEALTH',
          sumInsured: '500000',
          premiumAmount: '11000',
          premiumFrequency: 'ANNUAL',
          startDate,
          endDate,
          renewalDate,
          status: 'LAPSED',
        },
      });
      assert.equal(histPol.status, 201);
      const histPolId = histPol.json.data.id;

      // Record a payment so history exists
      const pay = await apiRequest('POST', `/api/insurance/policies/${histPolId}/payments`, {
        session: userA,
        body: {
          paymentDate: today,
          amountPaid: '11000',
          paymentMethod: 'UPI',
        },
      });
      assert.equal(pay.status, 201);

      // Hard delete mode=delete must fail with 409 POLICY_HAS_HISTORY
      const blockedDel = await apiRequest(
        'DELETE',
        `/api/insurance/policies/${histPolId}?mode=delete`,
        { session: userA }
      );
      assert.equal(blockedDel.status, 409);
      assert.equal(blockedDel.json.code, 'POLICY_HAS_HISTORY');

      // Default DELETE (mode=auto) archives safely & records archivedFromStatus = 'LAPSED'
      const autoDel = await apiRequest('DELETE', `/api/insurance/policies/${histPolId}`, {
        session: userA,
      });
      assert.equal(autoDel.status, 200);
      assert.equal(autoDel.json.action, 'ARCHIVED');
      assert.equal(autoDel.json.data.status, 'ARCHIVED');
      assert.equal(autoDel.json.data.archivedFromStatus, 'LAPSED');
      assert.equal(autoDel.json.data.isActive, false);

      // Recording payment on archived policy fails with 409 INVALID_POLICY_STATE
      const payArchived = await apiRequest(
        'POST',
        `/api/insurance/policies/${histPolId}/payments`,
        {
          session: userA,
          body: {
            paymentDate: today,
            amountPaid: '1000',
            paymentMethod: 'CASH',
          },
        }
      );
      assert.equal(payArchived.status, 409);
      assert.equal(payArchived.json.code, 'INVALID_POLICY_STATE');

      // Restoring brings back exact status = 'LAPSED'
      const restored = await apiRequest('POST', `/api/insurance/policies/${histPolId}/restore`, {
        session: userA,
      });
      assert.equal(restored.status, 200);
      assert.equal(restored.json.data.status, 'LAPSED');
      assert.equal(restored.json.data.isActive, true);
      assert.equal(restored.json.data.archivedFromStatus, null);

      // 2) Unused policy (1 term, 0 payments, 0 amendments) can be permanently deleted
      const unusedPol = await apiRequest('POST', '/api/insurance/policies', {
        session: userA,
        body: {
          policyName: 'Unused Draft Policy',
          provider: 'Acko',
          policyNumber: 'DEL-2026-5002',
          policyType: 'OTHER',
          sumInsured: '100000',
          premiumAmount: '1200',
          premiumFrequency: 'ANNUAL',
          startDate,
          endDate,
          renewalDate,
        },
      });
      assert.equal(unusedPol.status, 201);
      const unusedId = unusedPol.json.data.id;

      const hardDel = await apiRequest(
        'DELETE',
        `/api/insurance/policies/${unusedId}?mode=delete`,
        { session: userA }
      );
      assert.equal(hardDel.status, 200);
      assert.equal(hardDel.json.action, 'DELETED');

      const afterDel = await apiRequest('GET', `/api/insurance/policies/${unusedId}`, {
        session: userA,
      });
      assert.equal(afterDel.status, 404);
    });
  });

  // ==========================================================================
  // SUITE 6: Dashboard KPIs, Renewals View & Scope Boundary Verification
  // ==========================================================================
  describe('Suite 6 — Dashboard KPIs, Renewals View & Phase 12A Scope Boundaries', () => {
    it('computes exact Decimal.js KPIs, renewal buckets, and exposes zero pending-installment fields', async () => {
      // Fresh User C so exact KPI totals are 100% deterministic
      const userC = await registerUser('ins_user_c_kpi', 'KPI Verification User');

      // Policy 1: ACTIVE, MONTHLY 1000.50 -> annualized 12006.00, upcoming renewal in 10 days
      const p1 = await apiRequest('POST', '/api/insurance/policies', {
        session: userC,
        body: {
          policyName: 'Active Monthly Health',
          provider: 'Niva Bupa',
          policyNumber: 'KPI-001',
          policyType: 'HEALTH',
          sumInsured: '1000000',
          premiumAmount: '1000.50',
          premiumFrequency: 'MONTHLY',
          startDate: addDaysIso(today, -300),
          endDate: addDaysIso(today, 25),
          renewalDate: addDaysIso(today, 10),
        },
      });
      assert.equal(p1.status, 201);

      // Policy 2: ACTIVE, QUARTERLY 2500.25 -> annualized 10001.00, renewal OVERDUE (-3 days) while endDate still future (+10 days)
      const p2 = await apiRequest('POST', '/api/insurance/policies', {
        session: userC,
        body: {
          policyName: 'Active Quarterly Life',
          provider: 'LIC',
          policyNumber: 'KPI-002',
          policyType: 'LIFE',
          sumInsured: '2000000',
          premiumAmount: '2500.25',
          premiumFrequency: 'QUARTERLY',
          startDate: addDaysIso(today, -355),
          endDate: addDaysIso(today, 10),
          renewalDate: addDaysIso(today, -3),
        },
      });
      assert.equal(p2.status, 201);

      // Policy 3: ACTIVE, SINGLE 50000 -> annualized 0.00, sumInsured included
      const p3 = await apiRequest('POST', '/api/insurance/policies', {
        session: userC,
        body: {
          policyName: 'Single Premium Endowment',
          provider: 'HDFC Life',
          policyNumber: 'KPI-003',
          policyType: 'LIFE',
          sumInsured: '500000',
          premiumAmount: '50000',
          premiumFrequency: 'SINGLE',
          startDate: addDaysIso(today, -100),
          endDate: addDaysIso(today, 1000),
          renewalDate: addDaysIso(today, 990),
        },
      });
      assert.equal(p3.status, 201);

      // Policy 4: Stored ACTIVE but endDate in past -> effectiveStatus = EXPIRED (excluded from active KPIs)
      const p4 = await apiRequest('POST', '/api/insurance/policies', {
        session: userC,
        body: {
          policyName: 'Expired Vehicle Policy',
          provider: 'Digit',
          policyNumber: 'KPI-004',
          policyType: 'VEHICLE',
          sumInsured: '700000',
          premiumAmount: '14000',
          premiumFrequency: 'ANNUAL',
          startDate: addDaysIso(today, -400),
          endDate: addDaysIso(today, -5),
          renewalDate: addDaysIso(today, -15),
        },
      });
      assert.equal(p4.status, 201);
      assert.equal(p4.json.data.status, 'ACTIVE');
      assert.equal(p4.json.data.effectiveStatus, 'EXPIRED');

      // Policy 5: LAPSED (excluded from active KPIs)
      const p5 = await apiRequest('POST', '/api/insurance/policies', {
        session: userC,
        body: {
          policyName: 'Lapsed Term Policy',
          provider: 'Tata AIA',
          policyNumber: 'KPI-005',
          policyType: 'TERM',
          sumInsured: '5000000',
          premiumAmount: '12000',
          premiumFrequency: 'ANNUAL',
          startDate: addDaysIso(today, -200),
          endDate: addDaysIso(today, 165),
          renewalDate: addDaysIso(today, 150),
          status: 'LAPSED',
        },
      });
      assert.equal(p5.status, 201);

      // Record 2 payments: one in current year (YTD), one in prior year
      const currentYear = today.slice(0, 4);
      const priorYearDate = `${Number(currentYear) - 1}-06-15`;
      await apiRequest('POST', `/api/insurance/policies/${p1.json.data.id}/payments`, {
        session: userC,
        body: { paymentDate: today, amountPaid: '1000.50', paymentMethod: 'UPI' },
      });
      await apiRequest('POST', `/api/insurance/policies/${p2.json.data.id}/payments`, {
        session: userC,
        body: { paymentDate: priorYearDate, amountPaid: '2500.25', paymentMethod: 'NET_BANKING' },
      });

      // Verify Dashboard
      const dashRes = await apiRequest('GET', '/api/insurance/dashboard?renewalWindowDays=30', {
        session: userC,
      });
      assert.equal(dashRes.status, 200);
      const dash = dashRes.json.data;

      assert.equal(dash.totalActivePolicies, 3);
      assert.equal(dash.totalSumInsured, '3500000.00');
      assert.equal(dash.annualizedPremium, '22007.00'); // 12006.00 + 10001.00 + 0.00
      assert.equal(dash.totalPaidAllTime, '3500.75');
      assert.equal(dash.totalPaidYtd, '1000.50');
      assert.equal(dash.upcomingRenewalsCount, 1);
      assert.equal(dash.overdueRenewalsCount, 1);
      assert.equal(dash.expiredPoliciesCount, 1);
      assert.equal(dash.lapsedPoliciesCount, 1);
      assert.equal(dash.upcomingRenewals[0].policyNumber, 'KPI-001');
      assert.equal(dash.overdueRenewals[0].policyNumber, 'KPI-002');

      // Explicitly verify NO deferred Phase 12B pending-installment fields exist
      assert.equal('pendingPremiumsCount' in dash, false);
      assert.equal('pendingPremiumAmount' in dash, false);
      assert.equal('upcomingPremiumPayments' in dash, false);

      // Verify Renewals endpoint
      const renRes = await apiRequest('GET', '/api/insurance/renewals?days=30', {
        session: userC,
      });
      assert.equal(renRes.status, 200);
      const ren = renRes.json.data;
      assert.equal(ren.upcomingRenewals.length, 1);
      assert.equal(ren.overdueRenewals.length, 1);
      assert.equal(ren.expiredPolicies.length, 1);
      assert.equal(ren.lapsedPolicies.length, 1);
      assert.equal('upcomingPremiumPayments' in ren, false);

      // Verify filtering by computed effectiveStatus=EXPIRED on GET /policies
      const expiredList = await apiRequest('GET', '/api/insurance/policies?status=EXPIRED', {
        session: userC,
      });
      assert.equal(expiredList.status, 200);
      assert.equal(expiredList.json.data.total, 1);
      assert.equal(expiredList.json.data.items[0].policyNumber, 'KPI-004');
      assert.equal(expiredList.json.data.items[0].effectiveStatus, 'EXPIRED');

      // Direct service sanity check: InsuranceService.getDashboard matches HTTP output
      const svcDash = await InsuranceService.getDashboard(userC.userId, {
        renewalWindowDays: 30,
        todayOverride: today,
      });
      assert.equal(svcDash.annualizedPremium, '22007.00');
      assert.equal(svcDash.totalSumInsured, '3500000.00');
    });

    it('bounds totalPaidYtd by current IST business date while preserving totalPaidAllTime (M-2)', async () => {
      const userD = await registerUser('ins_user_d_ytd', 'YTD Boundary User');
      const fixedIstToday = '2026-06-15';

      const created = await apiRequest('POST', '/api/insurance/policies', {
        session: userD,
        body: {
          policyName: 'YTD Boundary Policy',
          provider: 'HDFC ERGO',
          policyNumber: 'YTD-BOUNDARY-01',
          policyType: 'HEALTH',
          sumInsured: '1000000',
          premiumAmount: '5000',
          premiumFrequency: 'ANNUAL',
          startDate: '2026-01-01',
          endDate: '2026-12-31',
          renewalDate: '2026-12-15',
        },
      });
      assert.equal(created.status, 201);
      const polId = created.json.data.id;

      // 1. Prior calendar year payment -> excluded from 2026 YTD, included in all-time
      const pPriorYear = await apiRequest('POST', `/api/insurance/policies/${polId}/payments`, {
        session: userD,
        body: { paymentDate: '2025-12-20', amountPaid: '1000.00', paymentMethod: 'UPI' },
      });
      assert.equal(pPriorYear.status, 201);

      // 2. Earlier in 2026 (before fixedIstToday) -> included in YTD and all-time
      const pEarlierYtd = await apiRequest('POST', `/api/insurance/policies/${polId}/payments`, {
        session: userD,
        body: { paymentDate: '2026-03-10', amountPaid: '2000.50', paymentMethod: 'UPI' },
      });
      assert.equal(pEarlierYtd.status, 201);

      // 3. Exactly on fixedIstToday -> included in YTD and all-time
      const pOnToday = await apiRequest('POST', `/api/insurance/policies/${polId}/payments`, {
        session: userD,
        body: { paymentDate: '2026-06-15', amountPaid: '500.25', paymentMethod: 'NET_BANKING' },
      });
      assert.equal(pOnToday.status, 201);

      // 4. After fixedIstToday in same calendar year -> EXCLUDED from YTD, included in all-time
      const pFutureSameYear = await apiRequest('POST', `/api/insurance/policies/${polId}/payments`, {
        session: userD,
        body: { paymentDate: '2026-06-16', amountPaid: '3000.00', paymentMethod: 'AUTO_DEBIT' },
      });
      assert.equal(pFutureSameYear.status, 201);

      // Deterministic check at 2026-06-15
      const dashOnJun15 = await InsuranceService.getDashboard(userD.userId, {
        renewalWindowDays: 30,
        todayOverride: fixedIstToday,
      });
      assert.equal(dashOnJun15.asOfDate, '2026-06-15');
      assert.equal(dashOnJun15.totalPaidYtd, '2500.75'); // 2000.50 + 500.25 (excludes 2025-12-20 & 2026-06-16)
      assert.equal(dashOnJun15.totalPaidAllTime, '6500.75'); // all 4 recorded entries

      // Advancing business date by 1 day to 2026-06-16 includes the 2026-06-16 payment in YTD
      const dashOnJun16 = await InsuranceService.getDashboard(userD.userId, {
        renewalWindowDays: 30,
        todayOverride: '2026-06-16',
      });
      assert.equal(dashOnJun16.totalPaidYtd, '5500.75'); // 2000.50 + 500.25 + 3000.00
      assert.equal(dashOnJun16.totalPaidAllTime, '6500.75');
    });
  });
});

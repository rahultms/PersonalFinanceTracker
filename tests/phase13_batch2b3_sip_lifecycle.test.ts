/**
 * Phase 13 — Sub-Batch 2B.3: SIP Lifecycle Safety & Account Archival Policy Regression Suite
 *
 * Covers confirmed MED-06 findings M6-04, M6-05, and M6-06 across service layer, database state,
 * scheduler execution, and live Express HTTP API routes:
 *  - M6-04: SIP lifecycle validation (active entity checks on create & reassignment, no silent
 *           reactivation on metadata updates, terminal status transition enforcement).
 *  - M6-05: Due SIP listing and execution safety (exclude paused/cancelled/completed/inactive-entity
 *           SIPs, re-validate status & active entities in executeSIP & scheduler, preserve idempotency).
 *  - M6-06: Option A archive/deactivation policy for Investment Account, Instrument, and Source Bank
 *           Account (HTTP 409 Conflict with code ACTIVE_SIPS_EXIST, exact activeSipCount, clear
 *           message, zero auto-mutation of SIPs, transactional FOR UPDATE race safety).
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
  process.env.JWT_SECRET || 'phase13_batch2b3_sip_lifecycle_jwt_secret_minimum_64_chars';
process.env.AUTH_COOKIE_SECURE = 'false';
process.env.AUTH_COOKIE_SAMESITE = 'lax';
process.env.ALLOW_BEARER_AUTH_FALLBACK = 'false';
process.env.SIP_SCHEDULER_ENABLED = 'false';

import { closeDb, getRawPgClient, initDb } from '../backend/src/db/index.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { createApp } from '../backend/src/app.ts';
import { resetAllRateLimiters } from '../backend/src/middleware/rate-limit.middleware.ts';
import { AccountsService } from '../backend/src/services/accounts.service.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { MarketDataService } from '../backend/src/services/market-data.service.ts';
import { SIPService } from '../backend/src/services/sip.service.ts';
import { SIPSchedulerService } from '../backend/src/services/sip-scheduler.service.ts';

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

describe('Phase 13 — Sub-Batch 2B.3: SIP Lifecycle Safety & Account Archival Policy (M6-04..M6-06)', () => {
  let tmpDir: string;
  let server: http.Server;
  let baseUrl: string;
  let userA: AuthSession;
  let userB: AuthSession;
  let seq = 0;

  function nextTag(prefix: string): string {
    seq += 1;
    return `${prefix}_${seq}`;
  }

  async function apiRequest(
    method: string,
    urlPath: string,
    options: {
      auth?: AuthSession | null;
      body?: unknown;
      includeCsrf?: boolean;
    } = {}
  ): Promise<{ status: number; json: any }> {
    const auth = options.auth === undefined ? userA : options.auth;
    const headers: Record<string, string> = { Origin: baseUrl };

    if (auth) {
      headers.Cookie = auth.cookieHeader;
      const shouldSendCsrf =
        options.includeCsrf !== undefined
          ? options.includeCsrf
          : !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase());
      if (shouldSendCsrf) {
        headers['X-CSRF-Token'] = auth.csrfToken;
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
    return { status: res.status, json };
  }

  async function registerAndLogin(email: string, name: string): Promise<AuthSession> {
    const csrfRes = await fetch(`${baseUrl}/api/auth/csrf`, {
      method: 'GET',
      headers: { Origin: baseUrl },
    });
    assert.equal(csrfRes.status, 200);
    const csrfJson = (await csrfRes.json()) as { csrfToken: string };
    const preAuthCookies = getSetCookies(csrfRes.headers).map((c) => c.split(';')[0]);

    const res = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: preAuthCookies.join('; '),
        'X-CSRF-Token': csrfJson.csrfToken,
      },
      body: JSON.stringify({
        name,
        email,
        password: 'StrongPassword#2026!',
        currency: 'INR',
      }),
    });
    assert.equal(res.status, 201, `Failed to register ${email}`);
    const body = (await res.json()) as any;
    const authCookies = getSetCookies(res.headers).map((c) => c.split(';')[0]);
    const cookieHeader = authCookies.join('; ');

    const authCsrfRes = await fetch(`${baseUrl}/api/auth/csrf`, {
      method: 'GET',
      headers: { Origin: baseUrl, Cookie: cookieHeader },
    });
    assert.equal(authCsrfRes.status, 200);
    const authCsrfJson = (await authCsrfRes.json()) as { csrfToken: string };
    const refreshedCookies = getSetCookies(authCsrfRes.headers).map((c) => c.split(';')[0]);

    const mergedMap = new Map<string, string>();
    for (const c of [...authCookies, ...refreshedCookies]) {
      const eq = c.indexOf('=');
      if (eq > 0) mergedMap.set(c.slice(0, eq), c);
    }

    return {
      userId: body.data.user.id,
      email,
      cookieHeader: Array.from(mergedMap.values()).join('; '),
      csrfToken: authCsrfJson.csrfToken,
    };
  }

  async function createFixtureSet(
    userId: string,
    opts?: { bankBalance?: string; navPrice?: string; isActiveBank?: boolean }
  ) {
    const tag = nextTag('FIX');
    const bankAccount = await AccountsService.createAccount(userId, {
      name: `Bank ${tag}`,
      type: 'BANK',
      openingBalance: opts?.bankBalance ?? '100000.00',
      currency: 'INR',
      isActive: opts?.isActiveBank ?? true,
    });

    const invAccount = await InvestmentAccountsService.createAccount(userId, {
      name: `Demat ${tag}`,
      accountType: 'MUTUAL_FUND',
      platform: 'Kuvera',
      currency: 'INR',
    });

    const instrument = await InvestmentInstrumentsService.createInstrument(userId, {
      name: `Nifty 50 Index ${tag}`,
      instrumentType: 'MUTUAL_FUND',
      symbol: `NIFTY_${tag}`,
      exchange: 'AMFI',
      currency: 'INR',
    });

    await MarketDataService.recordPrice(userId, instrument.id, {
      price: opts?.navPrice ?? '100.0000',
      priceTimestamp: '2026-01-10T10:00:00.000Z',
      source: 'MANUAL',
    });

    return { bankAccount, invAccount, instrument };
  }

  before(async () => {
    await closeDb();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-batch2b3-'));
    delete process.env.DATABASE_URL;
    await initDb({ dataDir: tmpDir });
    await runMigrations();
    resetAllRateLimiters();
    SIPSchedulerService.stop();
    SIPSchedulerService.resetShutdownState();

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

    userA = await registerAndLogin('batch2b3_a@example.com', 'User A');
    userB = await registerAndLogin('batch2b3_b@example.com', 'User B');
  });

  after(async () => {
    SIPSchedulerService.stop();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await closeDb();
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // ============================================================================
  // M6-04: SIP Lifecycle Validation
  // ============================================================================

  it('1. Rejects creating SIP with an inactive/archived investment account (service + HTTP 400)', async () => {
    const { bankAccount, invAccount, instrument } = await createFixtureSet(userA.userId);
    await InvestmentAccountsService.archiveAccount(userA.userId, invAccount.id);

    await assert.rejects(
      () =>
        SIPService.createSIPPlan(userA.userId, {
          investmentAccountId: invAccount.id,
          instrumentId: instrument.id,
          sourceAccountId: bankAccount.id,
          amount: '5000.00',
          frequency: 'MONTHLY',
          startDate: '2026-01-15',
        }),
      /inactive|archived/i
    );

    const res = await apiRequest('POST', '/api/investments/sips', {
      body: {
        investmentAccountId: invAccount.id,
        instrumentId: instrument.id,
        sourceAccountId: bankAccount.id,
        amount: '5000.00',
        frequency: 'MONTHLY',
        startDate: '2026-01-15',
      },
    });
    assert.equal(res.status, 400);
    assert.match(String(res.json?.error || ''), /inactive|archived/i);
  });

  it('2. Rejects creating SIP with an inactive/archived instrument (service + HTTP 400)', async () => {
    const { bankAccount, invAccount, instrument } = await createFixtureSet(userA.userId);
    await InvestmentInstrumentsService.archiveInstrument(userA.userId, instrument.id);

    await assert.rejects(
      () =>
        SIPService.createSIPPlan(userA.userId, {
          investmentAccountId: invAccount.id,
          instrumentId: instrument.id,
          sourceAccountId: bankAccount.id,
          amount: '5000.00',
          frequency: 'MONTHLY',
          startDate: '2026-01-15',
        }),
      /inactive|archived/i
    );

    const res = await apiRequest('POST', '/api/investments/sips', {
      body: {
        investmentAccountId: invAccount.id,
        instrumentId: instrument.id,
        sourceAccountId: bankAccount.id,
        amount: '5000.00',
        frequency: 'MONTHLY',
        startDate: '2026-01-15',
      },
    });
    assert.equal(res.status, 400);
    assert.match(String(res.json?.error || ''), /inactive|archived/i);
  });

  it('3. Rejects creating SIP with an inactive/archived source bank account (service + HTTP 400)', async () => {
    const { bankAccount, invAccount, instrument } = await createFixtureSet(userA.userId);
    await AccountsService.updateAccount(userA.userId, bankAccount.id, { isActive: false });

    await assert.rejects(
      () =>
        SIPService.createSIPPlan(userA.userId, {
          investmentAccountId: invAccount.id,
          instrumentId: instrument.id,
          sourceAccountId: bankAccount.id,
          amount: '5000.00',
          frequency: 'MONTHLY',
          startDate: '2026-01-15',
        }),
      /inactive|archived/i
    );

    const res = await apiRequest('POST', '/api/investments/sips', {
      body: {
        investmentAccountId: invAccount.id,
        instrumentId: instrument.id,
        sourceAccountId: bankAccount.id,
        amount: '5000.00',
        frequency: 'MONTHLY',
        startDate: '2026-01-15',
      },
    });
    assert.equal(res.status, 400);
    assert.match(String(res.json?.error || ''), /inactive|archived/i);
  });

  it('4. Rejects updating SIP with newly assigned inactive entities while preserving unchanged historical references on metadata edits', async () => {
    const { bankAccount, invAccount, instrument } = await createFixtureSet(userA.userId);
    const { bankAccount: inactiveBank, invAccount: inactiveInv, instrument: inactiveInst } =
      await createFixtureSet(userA.userId);

    await AccountsService.updateAccount(userA.userId, inactiveBank.id, { isActive: false });
    await InvestmentAccountsService.archiveAccount(userA.userId, inactiveInv.id);
    await InvestmentInstrumentsService.archiveInstrument(userA.userId, inactiveInst.id);

    const sip = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: invAccount.id,
      instrumentId: instrument.id,
      sourceAccountId: bankAccount.id,
      amount: '4000.00',
      frequency: 'MONTHLY',
      startDate: '2026-01-15',
    });

    // Reject reassigning sourceAccountId to inactive bank account
    const bankRes = await apiRequest('PUT', `/api/investments/sips/${sip.id}`, {
      body: { sourceAccountId: inactiveBank.id },
    });
    assert.equal(bankRes.status, 400);
    assert.match(String(bankRes.json?.error || ''), /inactive|archived/i);

    // Reject reassigning investmentAccountId to inactive investment account
    const invRes = await apiRequest('PUT', `/api/investments/sips/${sip.id}`, {
      body: { investmentAccountId: inactiveInv.id },
    });
    assert.equal(invRes.status, 400);
    assert.match(String(invRes.json?.error || ''), /inactive|archived/i);

    // Reject reassigning instrumentId to inactive instrument
    const instRes = await apiRequest('PUT', `/api/investments/sips/${sip.id}`, {
      body: { instrumentId: inactiveInst.id },
    });
    assert.equal(instRes.status, 400);
    assert.match(String(instRes.json?.error || ''), /inactive|archived/i);

    // Pause SIP, archive its original instrument, then confirm non-activating metadata update preserves historical reference
    await SIPService.setStatus(userA.userId, sip.id, 'PAUSED');
    await InvestmentInstrumentsService.archiveInstrument(userA.userId, instrument.id);

    const metaRes = await apiRequest('PUT', `/api/investments/sips/${sip.id}`, {
      body: { notes: 'Paused historical note' },
    });
    assert.equal(metaRes.status, 200);
    assert.equal(metaRes.json.data.status, 'PAUSED');
    assert.equal(metaRes.json.data.notes, 'Paused historical note');
    assert.equal(metaRes.json.data.instrumentId, instrument.id);

    // Attempting to reactivate a PAUSED SIP whose instrument is now inactive must be rejected
    const resumeRes = await apiRequest('PATCH', `/api/investments/sips/${sip.id}/status`, {
      body: { status: 'ACTIVE' },
    });
    assert.equal(resumeRes.status, 400);
    assert.match(String(resumeRes.json?.error || ''), /inactive|archived/i);
  });

  it('5. Unrelated SIP metadata update does NOT silently reactivate paused/cancelled SIPs and rejects invalid lifecycle transitions', async () => {
    const { bankAccount, invAccount, instrument } = await createFixtureSet(userA.userId);

    // Reject creating new SIP directly in terminal states
    await assert.rejects(
      () =>
        SIPService.createSIPPlan(userA.userId, {
          investmentAccountId: invAccount.id,
          instrumentId: instrument.id,
          sourceAccountId: bankAccount.id,
          amount: '3000.00',
          frequency: 'MONTHLY',
          startDate: '2026-01-15',
          status: 'CANCELLED',
        }),
      /invalid initial sip status|ACTIVE or PAUSED/i
    );

    const sip = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: invAccount.id,
      instrumentId: instrument.id,
      sourceAccountId: bankAccount.id,
      amount: '3000.00',
      frequency: 'MONTHLY',
      startDate: '2026-01-15',
    });

    // Pause SIP and perform unrelated PUT update without status field
    await SIPService.setStatus(userA.userId, sip.id, 'PAUSED');
    const pausedUpdate = await apiRequest('PUT', `/api/investments/sips/${sip.id}`, {
      body: { amount: '3500.00', notes: 'Updated while paused' },
    });
    assert.equal(pausedUpdate.status, 200);
    assert.equal(pausedUpdate.json.data.status, 'PAUSED', 'PUT without status must NOT silently reactivate PAUSED SIP');
    assert.equal(Number(pausedUpdate.json.data.amount), 3500);

    // Cancel SIP and verify unrelated PUT keeps CANCELLED
    await SIPService.setStatus(userA.userId, sip.id, 'CANCELLED');
    const cancelledUpdate = await apiRequest('PUT', `/api/investments/sips/${sip.id}`, {
      body: { notes: 'Updated while cancelled' },
    });
    assert.equal(cancelledUpdate.status, 200);
    assert.equal(cancelledUpdate.json.data.status, 'CANCELLED', 'PUT without status must NOT silently reactivate CANCELLED SIP');

    // Invalid transitions out of CANCELLED must fail via both PUT and PATCH
    const reactivateViaPut = await apiRequest('PUT', `/api/investments/sips/${sip.id}`, {
      body: { status: 'ACTIVE' },
    });
    assert.equal(reactivateViaPut.status, 400);
    assert.match(String(reactivateViaPut.json?.error || ''), /cannot transition|terminal/i);

    const pauseCancelledViaPatch = await apiRequest('PATCH', `/api/investments/sips/${sip.id}/status`, {
      body: { status: 'PAUSED' },
    });
    assert.equal(pauseCancelledViaPatch.status, 400);
    assert.match(String(pauseCancelledViaPatch.json?.error || ''), /cannot transition|terminal/i);

    // Invalid transition out of COMPLETED must fail
    const completedSip = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: invAccount.id,
      instrumentId: instrument.id,
      sourceAccountId: bankAccount.id,
      amount: '2000.00',
      frequency: 'MONTHLY',
      startDate: '2026-01-10',
    });
    await SIPService.setStatus(userA.userId, completedSip.id, 'COMPLETED');
    const reactivateCompleted = await apiRequest('PATCH', `/api/investments/sips/${completedSip.id}/status`, {
      body: { status: 'ACTIVE' },
    });
    assert.equal(reactivateCompleted.status, 400);
    assert.match(String(reactivateCompleted.json?.error || ''), /cannot transition|terminal/i);
  });

  // ============================================================================
  // M6-05: Due SIP Listing & Execution Safety
  // ============================================================================

  it('6. Paused SIP is excluded from listDueSIPs (service + HTTP)', async () => {
    const { bankAccount, invAccount, instrument } = await createFixtureSet(userA.userId);
    const activeSip = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: invAccount.id,
      instrumentId: instrument.id,
      sourceAccountId: bankAccount.id,
      amount: '2500.00',
      frequency: 'MONTHLY',
      startDate: '2026-02-01',
    });
    const pausedSip = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: invAccount.id,
      instrumentId: instrument.id,
      sourceAccountId: bankAccount.id,
      amount: '2500.00',
      frequency: 'MONTHLY',
      startDate: '2026-02-01',
    });
    await SIPService.setStatus(userA.userId, pausedSip.id, 'PAUSED');

    const dueList = await SIPService.listDueSIPs(userA.userId, '2026-02-05');
    assert.ok(dueList.some((s: any) => s.id === activeSip.id));
    assert.ok(!dueList.some((s: any) => s.id === pausedSip.id), 'Paused SIP must be excluded from listDueSIPs');

    const res = await apiRequest('GET', '/api/investments/sips/due?asOfDate=2026-02-05');
    assert.equal(res.status, 200);
    assert.ok(!res.json.data.some((s: any) => s.id === pausedSip.id));

    await SIPService.setStatus(userA.userId, activeSip.id, 'CANCELLED');
  });

  it('7. Cancelled SIP is excluded from listDueSIPs (service + HTTP)', async () => {
    const { bankAccount, invAccount, instrument } = await createFixtureSet(userA.userId);
    const cancelledSip = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: invAccount.id,
      instrumentId: instrument.id,
      sourceAccountId: bankAccount.id,
      amount: '2500.00',
      frequency: 'MONTHLY',
      startDate: '2026-02-01',
    });
    await SIPService.setStatus(userA.userId, cancelledSip.id, 'CANCELLED');

    const dueList = await SIPService.listDueSIPs(userA.userId, '2026-02-05');
    assert.ok(!dueList.some((s: any) => s.id === cancelledSip.id), 'Cancelled SIP must be excluded from listDueSIPs');

    const res = await apiRequest('GET', '/api/investments/sips/due?asOfDate=2026-02-05');
    assert.equal(res.status, 200);
    assert.ok(!res.json.data.some((s: any) => s.id === cancelledSip.id));
  });

  it('8. Inactive-entity and completed SIPs are excluded from listDueSIPs', async () => {
    const { bankAccount, invAccount, instrument } = await createFixtureSet(userA.userId);
    const completedSip = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: invAccount.id,
      instrumentId: instrument.id,
      sourceAccountId: bankAccount.id,
      amount: '2500.00',
      frequency: 'MONTHLY',
      startDate: '2026-02-01',
    });
    await SIPService.setStatus(userA.userId, completedSip.id, 'COMPLETED');

    // Simulate legacy pre-existing ACTIVE SIPs whose entities were deactivated directly in DB
    const legacy1 = await createFixtureSet(userA.userId);
    const sipArchivedInv = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: legacy1.invAccount.id,
      instrumentId: legacy1.instrument.id,
      sourceAccountId: legacy1.bankAccount.id,
      amount: '1500.00',
      frequency: 'MONTHLY',
      startDate: '2026-02-01',
    });

    const legacy2 = await createFixtureSet(userA.userId);
    const sipArchivedInst = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: legacy2.invAccount.id,
      instrumentId: legacy2.instrument.id,
      sourceAccountId: legacy2.bankAccount.id,
      amount: '1500.00',
      frequency: 'MONTHLY',
      startDate: '2026-02-01',
    });

    const legacy3 = await createFixtureSet(userA.userId);
    const sipArchivedBank = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: legacy3.invAccount.id,
      instrumentId: legacy3.instrument.id,
      sourceAccountId: legacy3.bankAccount.id,
      amount: '1500.00',
      frequency: 'MONTHLY',
      startDate: '2026-02-01',
    });

    const client = await getRawPgClient();
    await client.query(`UPDATE investment_accounts SET is_active = FALSE WHERE id = $1`, [legacy1.invAccount.id]);
    await client.query(`UPDATE investment_instruments SET is_active = FALSE WHERE id = $1`, [legacy2.instrument.id]);
    await client.query(`UPDATE accounts SET is_active = FALSE WHERE id = $1`, [legacy3.bankAccount.id]);

    const dueList = await SIPService.listDueSIPs(userA.userId, '2026-02-05');
    const dueIds = new Set(dueList.map((s: any) => s.id));
    assert.ok(!dueIds.has(completedSip.id), 'Completed SIP must be excluded');
    assert.ok(!dueIds.has(sipArchivedInv.id), 'SIP with inactive investment account must be excluded');
    assert.ok(!dueIds.has(sipArchivedInst.id), 'SIP with inactive instrument must be excluded');
    assert.ok(!dueIds.has(sipArchivedBank.id), 'SIP with inactive source bank account must be excluded');

    // Clean up legacy active SIPs so scheduler test sees a clean slate
    await SIPService.setStatus(userA.userId, sipArchivedInv.id, 'CANCELLED');
    await SIPService.setStatus(userA.userId, sipArchivedInst.id, 'CANCELLED');
    await SIPService.setStatus(userA.userId, sipArchivedBank.id, 'CANCELLED');
  });

  it('9. Manual execution rejects PAUSED, CANCELLED, and COMPLETED SIPs with zero ledger mutation', async () => {
    const { bankAccount, invAccount, instrument } = await createFixtureSet(userA.userId, {
      bankBalance: '50000.00',
    });

    const states: Array<'PAUSED' | 'CANCELLED' | 'COMPLETED'> = ['PAUSED', 'CANCELLED', 'COMPLETED'];
    for (const targetStatus of states) {
      const sip = await SIPService.createSIPPlan(userA.userId, {
        investmentAccountId: invAccount.id,
        instrumentId: instrument.id,
        sourceAccountId: bankAccount.id,
        amount: '5000.00',
        frequency: 'MONTHLY',
        startDate: '2026-02-01',
      });
      await SIPService.setStatus(userA.userId, sip.id, targetStatus);

      const svcRes = await SIPService.executeSIP(userA.userId, sip.id, { executionDate: '2026-02-01' });
      assert.equal(svcRes.success, false);
      assert.equal(svcRes.status, 'INVALID_SIP');

      const httpRes = await apiRequest('POST', `/api/investments/sips/${sip.id}/execute`, {
        body: { executionDate: '2026-02-01' },
      });
      assert.equal(httpRes.status, 400);
      assert.equal(httpRes.json?.data?.status, 'INVALID_SIP');
    }

    const refreshedBank = await AccountsService.getAccountById(userA.userId, bankAccount.id);
    assert.equal(Number(refreshedBank?.currentBalance), 50000, 'Bank balance must remain untouched');
  });

  it('10. Scheduler execution applies the exact same lifecycle validation as manual execution', async () => {
    const eligible = await createFixtureSet(userA.userId, { bankBalance: '60000.00', navPrice: '100.0000' });
    const pausedSet = await createFixtureSet(userA.userId, { bankBalance: '60000.00', navPrice: '100.0000' });
    const archivedSet = await createFixtureSet(userA.userId, { bankBalance: '60000.00', navPrice: '100.0000' });

    const eligibleSip = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: eligible.invAccount.id,
      instrumentId: eligible.instrument.id,
      sourceAccountId: eligible.bankAccount.id,
      amount: '5000.00',
      frequency: 'MONTHLY',
      startDate: '2026-02-10',
    });

    const pausedSip = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: pausedSet.invAccount.id,
      instrumentId: pausedSet.instrument.id,
      sourceAccountId: pausedSet.bankAccount.id,
      amount: '5000.00',
      frequency: 'MONTHLY',
      startDate: '2026-02-10',
    });
    await SIPService.setStatus(userA.userId, pausedSip.id, 'PAUSED');

    const archivedEntitySip = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: archivedSet.invAccount.id,
      instrumentId: archivedSet.instrument.id,
      sourceAccountId: archivedSet.bankAccount.id,
      amount: '5000.00',
      frequency: 'MONTHLY',
      startDate: '2026-02-10',
    });
    // Simulate legacy archived source bank account directly in DB
    const client = await getRawPgClient();
    await client.query(`UPDATE accounts SET is_active = FALSE WHERE id = $1`, [archivedSet.bankAccount.id]);

    const cycle = await SIPSchedulerService.runCycle({
      asOfDate: '2026-02-10',
      executionDate: '2026-02-10',
    });
    assert.ok(cycle.details.some((d) => d.sipPlanId === eligibleSip.id && d.status === 'EXECUTED'));
    assert.ok(!cycle.details.some((d) => d.sipPlanId === pausedSip.id), 'Scheduler must not run paused SIP');
    assert.ok(
      !cycle.details.some((d) => d.sipPlanId === archivedEntitySip.id),
      'Scheduler must not run SIP with inactive bank account'
    );

    const eligibleBankAfter = await AccountsService.getAccountById(userA.userId, eligible.bankAccount.id);
    const pausedBankAfter = await AccountsService.getAccountById(userA.userId, pausedSet.bankAccount.id);
    const archivedBankAfter = await AccountsService.getAccountById(userA.userId, archivedSet.bankAccount.id);
    assert.equal(Number(eligibleBankAfter?.currentBalance), 55000);
    assert.equal(Number(pausedBankAfter?.currentBalance), 60000);
    assert.equal(Number(archivedBankAfter?.currentBalance), 60000);

    await SIPService.setStatus(userA.userId, eligibleSip.id, 'CANCELLED');
    await SIPService.setStatus(userA.userId, archivedEntitySip.id, 'CANCELLED');
  });

  it('11. Execution rejects SIP linked to archived investment account, archived instrument, or archived source bank account', async () => {
    const client = await getRawPgClient();

    // Case A: archived investment account
    const setInv = await createFixtureSet(userA.userId, { bankBalance: '50000.00' });
    const sipInv = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: setInv.invAccount.id,
      instrumentId: setInv.instrument.id,
      sourceAccountId: setInv.bankAccount.id,
      amount: '5000.00',
      frequency: 'MONTHLY',
      startDate: '2026-02-15',
    });
    await client.query(`UPDATE investment_accounts SET is_active = FALSE WHERE id = $1`, [setInv.invAccount.id]);

    const resInv = await apiRequest('POST', `/api/investments/sips/${sipInv.id}/execute`, {
      body: { executionDate: '2026-02-15' },
    });
    assert.equal(resInv.status, 400);
    assert.equal(resInv.json?.data?.status, 'ACCOUNT_UNAVAILABLE');
    assert.equal(Number((await AccountsService.getAccountById(userA.userId, setInv.bankAccount.id))?.currentBalance), 50000);
    assert.equal((await SIPService.getSIPPlanById(userA.userId, sipInv.id))?.nextDueDate.toISOString().slice(0, 10), '2026-02-15');

    // Case B: archived instrument
    const setInst = await createFixtureSet(userA.userId, { bankBalance: '50000.00' });
    const sipInst = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: setInst.invAccount.id,
      instrumentId: setInst.instrument.id,
      sourceAccountId: setInst.bankAccount.id,
      amount: '5000.00',
      frequency: 'MONTHLY',
      startDate: '2026-02-15',
    });
    await client.query(`UPDATE investment_instruments SET is_active = FALSE WHERE id = $1`, [setInst.instrument.id]);

    const resInst = await SIPService.executeSIP(userA.userId, sipInst.id, { executionDate: '2026-02-15' });
    assert.equal(resInst.success, false);
    assert.equal(resInst.status, 'ACCOUNT_UNAVAILABLE');
    assert.equal(Number((await AccountsService.getAccountById(userA.userId, setInst.bankAccount.id))?.currentBalance), 50000);

    // Case C: archived source bank account
    const setBank = await createFixtureSet(userA.userId, { bankBalance: '50000.00' });
    const sipBank = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: setBank.invAccount.id,
      instrumentId: setBank.instrument.id,
      sourceAccountId: setBank.bankAccount.id,
      amount: '5000.00',
      frequency: 'MONTHLY',
      startDate: '2026-02-15',
    });
    await client.query(`UPDATE accounts SET is_active = FALSE WHERE id = $1`, [setBank.bankAccount.id]);

    const resBank = await SIPService.executeSIP(userA.userId, sipBank.id, { executionDate: '2026-02-15' });
    assert.equal(resBank.success, false);
    assert.equal(resBank.status, 'ACCOUNT_UNAVAILABLE');
    assert.equal(Number((await AccountsService.getAccountById(userA.userId, setBank.bankAccount.id))?.currentBalance), 50000);

    // Zero investment transactions created across all three
    const txCheck = await client.query(
      `SELECT COUNT(*)::int AS cnt FROM investment_transactions WHERE instrument_id IN ($1, $2, $3)`,
      [setInv.instrument.id, setInst.instrument.id, setBank.instrument.id]
    );
    assert.equal(txCheck.rows[0].cnt, 0);

    await SIPService.setStatus(userA.userId, sipInv.id, 'CANCELLED');
    await SIPService.setStatus(userA.userId, sipInst.id, 'CANCELLED');
    await SIPService.setStatus(userA.userId, sipBank.id, 'CANCELLED');
  });

  it('12. Duplicate execution for the same schedule period remains prevented (idempotent)', async () => {
    const { bankAccount, invAccount, instrument } = await createFixtureSet(userA.userId, {
      bankBalance: '40000.00',
      navPrice: '200.0000',
    });
    const sip = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: invAccount.id,
      instrumentId: instrument.id,
      sourceAccountId: bankAccount.id,
      amount: '4000.00',
      frequency: 'MONTHLY',
      startDate: '2026-03-01',
    });

    const first = await SIPService.executeSIP(userA.userId, sip.id, { executionDate: '2026-03-01' });
    assert.equal(first.success, true);
    assert.equal(first.status, 'EXECUTED');

    // Immediate second call for the same date sees next_due_date already advanced -> NOT_DUE
    const second = await SIPService.executeSIP(userA.userId, sip.id, {
      executionDate: '2026-03-01',
    });
    assert.equal(second.success, false);
    assert.equal(second.status, 'NOT_DUE');

    // Even if next_due_date were replayed for the exact same schedule period (2026-03-01), duplicate guard returns ALREADY_EXECUTED
    const client = await getRawPgClient();
    await client.query(`UPDATE sip_plans SET next_due_date = '2026-03-01' WHERE id = $1`, [sip.id]);
    const replayed = await SIPService.executeSIP(userA.userId, sip.id, {
      executionDate: '2026-03-01',
    });
    assert.equal(replayed.success, false);
    assert.equal(replayed.status, 'ALREADY_EXECUTED');

    // Bank debited exactly once
    const bankAfter = await AccountsService.getAccountById(userA.userId, bankAccount.id);
    assert.equal(Number(bankAfter?.currentBalance), 36000);

    // Exactly 1 executed sip_executions row for due_date 2026-03-01
    const execCount = await client.query(
      `SELECT COUNT(*)::int AS cnt FROM sip_executions WHERE sip_plan_id = $1 AND status = 'EXECUTED'`,
      [sip.id]
    );
    assert.equal(execCount.rows[0].cnt, 1);

    await SIPService.setStatus(userA.userId, sip.id, 'CANCELLED');
  });

  // ============================================================================
  // M6-06: Option A Archive/Deactivate Policy
  // ============================================================================

  it('13. Archiving or deactivating an investment account with active SIPs returns HTTP 409 and leaves SIPs untouched', async () => {
    const { bankAccount, invAccount, instrument } = await createFixtureSet(userA.userId);
    const sip = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: invAccount.id,
      instrumentId: instrument.id,
      sourceAccountId: bankAccount.id,
      amount: '5000.00',
      frequency: 'MONTHLY',
      startDate: '2026-04-01',
    });

    // DELETE /api/investments/accounts/:id -> 409
    const delRes = await apiRequest('DELETE', `/api/investments/accounts/${invAccount.id}`);
    assert.equal(delRes.status, 409);
    assert.equal(delRes.json.code, 'ACTIVE_SIPS_EXIST');
    assert.equal(delRes.json.activeSipCount, 1);
    assert.match(String(delRes.json.error || ''), /pause or cancel/i);

    // PUT /api/investments/accounts/:id { isActive: false } -> 409
    const putRes = await apiRequest('PUT', `/api/investments/accounts/${invAccount.id}`, {
      body: { isActive: false },
    });
    assert.equal(putRes.status, 409);
    assert.equal(putRes.json.code, 'ACTIVE_SIPS_EXIST');
    assert.equal(putRes.json.activeSipCount, 1);

    // Both investment account and SIP remain ACTIVE and untouched
    const accAfter = await InvestmentAccountsService.getAccountById(userA.userId, invAccount.id);
    const sipAfter = await SIPService.getSIPPlanById(userA.userId, sip.id);
    assert.equal(accAfter?.isActive, true);
    assert.equal(sipAfter?.status, 'ACTIVE');

    await SIPService.setStatus(userA.userId, sip.id, 'CANCELLED');
  });

  it('14. Archiving or deactivating an instrument with active SIPs returns HTTP 409 and leaves SIPs untouched', async () => {
    const { bankAccount, invAccount, instrument } = await createFixtureSet(userA.userId);
    const sip = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: invAccount.id,
      instrumentId: instrument.id,
      sourceAccountId: bankAccount.id,
      amount: '5000.00',
      frequency: 'MONTHLY',
      startDate: '2026-04-01',
    });

    // DELETE /api/investments/instruments/:id -> 409
    const delRes = await apiRequest('DELETE', `/api/investments/instruments/${instrument.id}`);
    assert.equal(delRes.status, 409);
    assert.equal(delRes.json.code, 'ACTIVE_SIPS_EXIST');
    assert.equal(delRes.json.activeSipCount, 1);
    assert.match(String(delRes.json.error || ''), /pause or cancel/i);

    // PUT /api/investments/instruments/:id { isActive: false } -> 409
    const putRes = await apiRequest('PUT', `/api/investments/instruments/${instrument.id}`, {
      body: { isActive: false },
    });
    assert.equal(putRes.status, 409);
    assert.equal(putRes.json.code, 'ACTIVE_SIPS_EXIST');
    assert.equal(putRes.json.activeSipCount, 1);

    // Both instrument and SIP remain ACTIVE and untouched
    const instAfter = await InvestmentInstrumentsService.getInstrumentById(userA.userId, instrument.id);
    const sipAfter = await SIPService.getSIPPlanById(userA.userId, sip.id);
    assert.equal(instAfter?.isActive, true);
    assert.equal(sipAfter?.status, 'ACTIVE');

    await SIPService.setStatus(userA.userId, sip.id, 'CANCELLED');
  });

  it('15. Archiving/deleting or deactivating a source bank account with active SIPs returns HTTP 409 and leaves SIPs untouched', async () => {
    const { bankAccount, invAccount, instrument } = await createFixtureSet(userA.userId);
    const sip = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: invAccount.id,
      instrumentId: instrument.id,
      sourceAccountId: bankAccount.id,
      amount: '5000.00',
      frequency: 'MONTHLY',
      startDate: '2026-04-01',
    });

    // DELETE /api/accounts/:id -> 409
    const delRes = await apiRequest('DELETE', `/api/accounts/${bankAccount.id}`);
    assert.equal(delRes.status, 409);
    assert.equal(delRes.json.code, 'ACTIVE_SIPS_EXIST');
    assert.equal(delRes.json.activeSipCount, 1);
    assert.match(String(delRes.json.error || ''), /pause or cancel/i);

    // PUT /api/accounts/:id { isActive: false } -> 409
    const putRes = await apiRequest('PUT', `/api/accounts/${bankAccount.id}`, {
      body: { isActive: false },
    });
    assert.equal(putRes.status, 409);
    assert.equal(putRes.json.code, 'ACTIVE_SIPS_EXIST');
    assert.equal(putRes.json.activeSipCount, 1);

    // Both bank account and SIP remain ACTIVE and untouched
    const bankAfter = await AccountsService.getAccountById(userA.userId, bankAccount.id);
    const sipAfter = await SIPService.getSIPPlanById(userA.userId, sip.id);
    assert.equal(bankAfter?.isActive, true);
    assert.equal(sipAfter?.status, 'ACTIVE');

    await SIPService.setStatus(userA.userId, sip.id, 'CANCELLED');
  });

  it('16. Archiving all 3 entities succeeds once linked SIPs are paused or cancelled (0 active SIPs)', async () => {
    const { bankAccount, invAccount, instrument } = await createFixtureSet(userA.userId);
    const sip1 = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: invAccount.id,
      instrumentId: instrument.id,
      sourceAccountId: bankAccount.id,
      amount: '3000.00',
      frequency: 'MONTHLY',
      startDate: '2026-04-01',
    });
    const sip2 = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: invAccount.id,
      instrumentId: instrument.id,
      sourceAccountId: bankAccount.id,
      amount: '4000.00',
      frequency: 'MONTHLY',
      startDate: '2026-04-05',
    });

    // Pause one, cancel the other -> activeSipCount === 0
    await SIPService.setStatus(userA.userId, sip1.id, 'PAUSED');
    await SIPService.setStatus(userA.userId, sip2.id, 'CANCELLED');

    const invDel = await apiRequest('DELETE', `/api/investments/accounts/${invAccount.id}`);
    assert.equal(invDel.status, 200);
    assert.equal((await InvestmentAccountsService.getAccountById(userA.userId, invAccount.id))?.isActive, false);

    const instDel = await apiRequest('DELETE', `/api/investments/instruments/${instrument.id}`);
    assert.equal(instDel.status, 200);
    assert.equal((await InvestmentInstrumentsService.getInstrumentById(userA.userId, instrument.id))?.isActive, false);

    // Bank account has 0 transactions but 2 historical SIP plans (paused/cancelled) -> soft-deactivates cleanly without FK error
    const bankDel = await apiRequest('DELETE', `/api/accounts/${bankAccount.id}`);
    assert.equal(bankDel.status, 200);
    assert.match(String(bankDel.json.message || ''), /deactivated/i);
    assert.equal((await AccountsService.getAccountById(userA.userId, bankAccount.id))?.isActive, false);

    // Historical SIP plans remain intact and unmodified
    assert.equal((await SIPService.getSIPPlanById(userA.userId, sip1.id))?.status, 'PAUSED');
    assert.equal((await SIPService.getSIPPlanById(userA.userId, sip2.id))?.status, 'CANCELLED');
  });

  it('17. Blocked archive response reports exact activeSipCount (excluding paused/cancelled SIPs) and clear guidance', async () => {
    const { bankAccount, invAccount, instrument } = await createFixtureSet(userA.userId);

    const active1 = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: invAccount.id,
      instrumentId: instrument.id,
      sourceAccountId: bankAccount.id,
      amount: '1000.00',
      frequency: 'MONTHLY',
      startDate: '2026-05-01',
    });
    const active2 = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: invAccount.id,
      instrumentId: instrument.id,
      sourceAccountId: bankAccount.id,
      amount: '2000.00',
      frequency: 'MONTHLY',
      startDate: '2026-05-05',
    });
    const paused = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: invAccount.id,
      instrumentId: instrument.id,
      sourceAccountId: bankAccount.id,
      amount: '3000.00',
      frequency: 'MONTHLY',
      startDate: '2026-05-10',
    });
    const cancelled = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: invAccount.id,
      instrumentId: instrument.id,
      sourceAccountId: bankAccount.id,
      amount: '4000.00',
      frequency: 'MONTHLY',
      startDate: '2026-05-15',
    });
    await SIPService.setStatus(userA.userId, paused.id, 'PAUSED');
    await SIPService.setStatus(userA.userId, cancelled.id, 'CANCELLED');

    const resInv = await apiRequest('DELETE', `/api/investments/accounts/${invAccount.id}`);
    assert.equal(resInv.status, 409);
    assert.equal(resInv.json.code, 'ACTIVE_SIPS_EXIST');
    assert.equal(resInv.json.activeSipCount, 2);
    assert.match(String(resInv.json.error || ''), /2 active SIP plans/i);
    assert.match(String(resInv.json.error || ''), /pause or cancel/i);

    const resInst = await apiRequest('DELETE', `/api/investments/instruments/${instrument.id}`);
    assert.equal(resInst.status, 409);
    assert.equal(resInst.json.activeSipCount, 2);

    const resBank = await apiRequest('DELETE', `/api/accounts/${bankAccount.id}`);
    assert.equal(resBank.status, 409);
    assert.equal(resBank.json.activeSipCount, 2);

    await SIPService.setStatus(userA.userId, active1.id, 'CANCELLED');
    await SIPService.setStatus(userA.userId, active2.id, 'CANCELLED');
  });

  // ============================================================================
  // Concurrency & Ownership Isolation
  // ============================================================================

  it('18. Concurrent SIP creation and entity archive cannot bypass Option A (never leaves archived entity with active SIP)', async () => {
    const scenarios = [
      {
        label: 'investment_account',
        archiveFn: (uid: string, set: Awaited<ReturnType<typeof createFixtureSet>>) =>
          InvestmentAccountsService.archiveAccount(uid, set.invAccount.id),
        isEntityActive: async (uid: string, set: Awaited<ReturnType<typeof createFixtureSet>>) =>
          (await InvestmentAccountsService.getAccountById(uid, set.invAccount.id))?.isActive ?? false,
      },
      {
        label: 'instrument',
        archiveFn: (uid: string, set: Awaited<ReturnType<typeof createFixtureSet>>) =>
          InvestmentInstrumentsService.archiveInstrument(uid, set.instrument.id),
        isEntityActive: async (uid: string, set: Awaited<ReturnType<typeof createFixtureSet>>) =>
          (await InvestmentInstrumentsService.getInstrumentById(uid, set.instrument.id))?.isActive ?? false,
      },
      {
        label: 'source_bank_account',
        archiveFn: (uid: string, set: Awaited<ReturnType<typeof createFixtureSet>>) =>
          AccountsService.deleteAccount(uid, set.bankAccount.id),
        isEntityActive: async (uid: string, set: Awaited<ReturnType<typeof createFixtureSet>>) =>
          (await AccountsService.getAccountById(uid, set.bankAccount.id))?.isActive ?? false,
      },
    ];

    const client = await getRawPgClient();

    for (const sc of scenarios) {
      const set = await createFixtureSet(userA.userId);
      const [createOutcome, archiveOutcome] = await Promise.allSettled([
        SIPService.createSIPPlan(userA.userId, {
          investmentAccountId: set.invAccount.id,
          instrumentId: set.instrument.id,
          sourceAccountId: set.bankAccount.id,
          amount: '2500.00',
          frequency: 'MONTHLY',
          startDate: '2026-06-01',
        }),
        sc.archiveFn(userA.userId, set),
      ]);

      // Exactly one must succeed and the other must be rejected (mutually exclusive under FOR UPDATE lock)
      const createSucceeded = createOutcome.status === 'fulfilled';
      const archiveSucceeded = archiveOutcome.status === 'fulfilled';
      assert.notEqual(
        createSucceeded,
        archiveSucceeded,
        `${sc.label}: create (${createOutcome.status}) and archive (${archiveOutcome.status}) must be mutually exclusive`
      );

      // Invariant: NEVER have an archived entity with an ACTIVE SIP plan
      const entityActive = await sc.isEntityActive(userA.userId, set);
      const activeSipRes = await client.query(
        `SELECT COUNT(*)::int AS cnt FROM sip_plans
         WHERE user_id = $1 AND investment_account_id = $2 AND status = 'ACTIVE'`,
        [userA.userId, set.invAccount.id]
      );
      const activeSipCount = activeSipRes.rows[0].cnt;
      assert.ok(
        !(entityActive === false && activeSipCount > 0),
        `${sc.label}: Option A invariant violated (archived entity has ${activeSipCount} active SIPs)`
      );

      if (createOutcome.status === 'fulfilled') {
        await SIPService.setStatus(userA.userId, createOutcome.value.id, 'CANCELLED');
      }
    }
  });

  it('19. Concurrent SIP execution and archive/pause cannot bypass lifecycle validation', async () => {
    // Race A: executeSIP vs archiveInvestmentAccount (Option A blocks archive while SIP is ACTIVE)
    const setA = await createFixtureSet(userA.userId, { bankBalance: '50000.00', navPrice: '100.0000' });
    const sipA = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: setA.invAccount.id,
      instrumentId: setA.instrument.id,
      sourceAccountId: setA.bankAccount.id,
      amount: '5000.00',
      frequency: 'MONTHLY',
      startDate: '2026-06-01',
    });

    const [execA, archiveA] = await Promise.allSettled([
      SIPService.executeSIP(userA.userId, sipA.id, { executionDate: '2026-06-01' }),
      InvestmentAccountsService.archiveAccount(userA.userId, setA.invAccount.id),
    ]);

    assert.equal(execA.status, 'fulfilled');
    assert.equal(execA.value.success, true);
    assert.equal(archiveA.status, 'rejected', 'Archive must be blocked while ACTIVE SIP exists');
    assert.equal((await InvestmentAccountsService.getAccountById(userA.userId, setA.invAccount.id))?.isActive, true);
    await SIPService.setStatus(userA.userId, sipA.id, 'CANCELLED');

    // Race B: executeSIP vs setStatus(PAUSED) — strictly serialized under sip_plans FOR UPDATE
    const setB = await createFixtureSet(userA.userId, { bankBalance: '50000.00', navPrice: '100.0000' });
    const sipB = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: setB.invAccount.id,
      instrumentId: setB.instrument.id,
      sourceAccountId: setB.bankAccount.id,
      amount: '5000.00',
      frequency: 'MONTHLY',
      startDate: '2026-06-01',
    });

    const [pauseRes, execB] = await Promise.allSettled([
      SIPService.setStatus(userA.userId, sipB.id, 'PAUSED'),
      SIPService.executeSIP(userA.userId, sipB.id, { executionDate: '2026-06-01' }),
    ]);

    assert.equal(pauseRes.status, 'fulfilled');
    assert.equal(execB.status, 'fulfilled');

    const bankBAfter = Number((await AccountsService.getAccountById(userA.userId, setB.bankAccount.id))?.currentBalance);
    const sipBAfter = await SIPService.getSIPPlanById(userA.userId, sipB.id);
    assert.equal(sipBAfter?.status, 'PAUSED');

    // If pause won first, executeSIP rejected with INVALID_SIP and bank balance is 50000.
    // If executeSIP won first, bank balance is 45000 and status was subsequently paused cleanly.
    if (execB.value.success) {
      assert.equal(bankBAfter, 45000);
    } else {
      assert.equal(execB.value.status, 'INVALID_SIP');
      assert.equal(bankBAfter, 50000);
    }
  });

  it('20. Cross-user ownership isolation remains enforced for SIP lifecycle and Option A archive guards', async () => {
    const setA = await createFixtureSet(userA.userId, { bankBalance: '50000.00' });
    const setB = await createFixtureSet(userB.userId, { bankBalance: '50000.00' });

    const sipA = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: setA.invAccount.id,
      instrumentId: setA.instrument.id,
      sourceAccountId: setA.bankAccount.id,
      amount: '5000.00',
      frequency: 'MONTHLY',
      startDate: '2026-07-01',
    });

    // User B cannot create a SIP referencing User A's investment account, instrument, or source bank account
    const crossInv = await apiRequest('POST', '/api/investments/sips', {
      auth: userB,
      body: {
        investmentAccountId: setA.invAccount.id,
        instrumentId: setB.instrument.id,
        sourceAccountId: setB.bankAccount.id,
        amount: '1000.00',
        frequency: 'MONTHLY',
        startDate: '2026-07-01',
      },
    });
    assert.equal(crossInv.status, 400);

    const crossInst = await apiRequest('POST', '/api/investments/sips', {
      auth: userB,
      body: {
        investmentAccountId: setB.invAccount.id,
        instrumentId: setA.instrument.id,
        sourceAccountId: setB.bankAccount.id,
        amount: '1000.00',
        frequency: 'MONTHLY',
        startDate: '2026-07-01',
      },
    });
    assert.equal(crossInst.status, 400);

    const crossBank = await apiRequest('POST', '/api/investments/sips', {
      auth: userB,
      body: {
        investmentAccountId: setB.invAccount.id,
        instrumentId: setB.instrument.id,
        sourceAccountId: setA.bankAccount.id,
        amount: '1000.00',
        frequency: 'MONTHLY',
        startDate: '2026-07-01',
      },
    });
    assert.equal(crossBank.status, 400);

    // User B cannot update, change status, or execute User A's SIP
    const crossPut = await apiRequest('PUT', `/api/investments/sips/${sipA.id}`, {
      auth: userB,
      body: { notes: 'Hijack attempt' },
    });
    assert.ok(crossPut.status === 400 || crossPut.status === 404);

    const crossPatch = await apiRequest('PATCH', `/api/investments/sips/${sipA.id}/status`, {
      auth: userB,
      body: { status: 'PAUSED' },
    });
    assert.ok(crossPatch.status === 400 || crossPatch.status === 404);

    const crossExec = await apiRequest('POST', `/api/investments/sips/${sipA.id}/execute`, {
      auth: userB,
      body: { executionDate: '2026-07-01' },
    });
    assert.equal(crossExec.status, 400);

    // User B cannot archive User A's entities (and gets not-found/access-denied, NOT leaking User A's SIP counts)
    const crossArchInv = await apiRequest('DELETE', `/api/investments/accounts/${setA.invAccount.id}`, { auth: userB });
    assert.notEqual(crossArchInv.status, 200);
    assert.notEqual(crossArchInv.status, 409);

    const crossArchInst = await apiRequest('DELETE', `/api/investments/instruments/${setA.instrument.id}`, { auth: userB });
    assert.notEqual(crossArchInst.status, 200);
    assert.notEqual(crossArchInst.status, 409);

    const crossArchBank = await apiRequest('DELETE', `/api/accounts/${setA.bankAccount.id}`, { auth: userB });
    assert.notEqual(crossArchBank.status, 200);
    assert.notEqual(crossArchBank.status, 409);

    // User B's own entities (with 0 SIPs) archive cleanly despite User A having active SIPs
    const ownArchInv = await apiRequest('DELETE', `/api/investments/accounts/${setB.invAccount.id}`, { auth: userB });
    assert.equal(ownArchInv.status, 200);

    // User A's SIP remains untouched and active
    assert.equal((await SIPService.getSIPPlanById(userA.userId, sipA.id))?.status, 'ACTIVE');
    await SIPService.setStatus(userA.userId, sipA.id, 'CANCELLED');
  });
});

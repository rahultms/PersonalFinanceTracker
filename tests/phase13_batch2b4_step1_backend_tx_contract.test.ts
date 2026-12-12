/**
 * Phase 13 — Sub-Batch 2B.4 — Step 1: Backend M6-07 & M6-08 Contract Hardening Test Suite
 *
 * Covers:
 *  - M6-07: GET /api/investments/transactions pagination (default, page, offset, precedence,
 *           strict validation 400s, array param 400s, zero-result metadata, deterministic
 *           tx.id DESC tie-breaking for identical timestamps) and parameterized search across
 *           instrument name, symbol, and notes with exact countQuery/dataQuery parity & user isolation.
 *  - M6-08: Canonical 13-type VALID_INVESTMENT_TRANSACTION_TYPES allowlist, trim().toUpperCase()
 *           normalization, HTTP 400 rejection for unsupported/array/blank values (no coercion to OTHER),
 *           and full queryability of corporate action history types (MERGER, DEMERGER, SPIN_OFF, etc.).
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
  process.env.JWT_SECRET || 'phase13_batch2b4_step1_backend_tx_contract_jwt_secret_64_chars';
process.env.AUTH_COOKIE_SECURE = 'false';
process.env.AUTH_COOKIE_SAMESITE = 'lax';
process.env.ALLOW_BEARER_AUTH_FALLBACK = 'false';

import { closeDb, getRawPgClient, initDb } from '../backend/src/db/index.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { createApp } from '../backend/src/app.ts';
import { resetAllRateLimiters } from '../backend/src/middleware/rate-limit.middleware.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { InvestmentTransactionsService } from '../backend/src/services/investment-transactions.service.ts';
import {
  VALID_INVESTMENT_TRANSACTION_TYPES,
  type ValidInvestmentTransactionType,
} from '../backend/src/utils/validation.ts';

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

describe('Phase 13 — Sub-Batch 2B.4 — Step 1: Backend M6-07 & M6-08 Contract Hardening', () => {
  let tmpDir: string;
  let server: http.Server;
  let baseUrl: string;
  let userA: AuthSession;
  let userB: AuthSession;

  let accountA1Id: string;
  let accountA2ArchivedId: string;
  let accountB1Id: string;

  let instInfyId: string;
  let instTcsId: string;
  let instSpecialId: string;
  let instUserBId: string;

  const sameTimestampTxIds: string[] = [];

  async function apiRequest(
    method: string,
    urlPath: string,
    options: {
      auth?: AuthSession | null;
      body?: unknown;
    } = {}
  ): Promise<{ status: number; json: any }> {
    const auth = options.auth === undefined ? userA : options.auth;
    const headers: Record<string, string> = { Origin: baseUrl };

    if (auth) {
      headers.Cookie = auth.cookieHeader;
      if (!['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase())) {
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
        email,
        password: 'StrongPassword#2026',
        name,
        currency: 'INR',
      }),
    });

    assert.equal(res.status, 201, `Failed to register ${email}: ${await res.clone().text()}`);
    const data = (await res.json()) as any;
    const cookies = getSetCookies(res.headers).map((c) => c.split(';')[0]);

    const postCsrfRes = await fetch(`${baseUrl}/api/auth/csrf`, {
      method: 'GET',
      headers: { Origin: baseUrl, Cookie: cookies.join('; ') },
    });
    assert.equal(postCsrfRes.status, 200);
    const postCsrfJson = (await postCsrfRes.json()) as { csrfToken: string };
    const postCsrfCookies = getSetCookies(postCsrfRes.headers).map((c) => c.split(';')[0]);

    const cookieMap = new Map<string, string>();
    for (const pair of [...cookies, ...postCsrfCookies]) {
      const idx = pair.indexOf('=');
      if (idx > 0) {
        cookieMap.set(pair.slice(0, idx), pair.slice(idx + 1));
      }
    }

    return {
      userId: data.data.user.id,
      email,
      cookieHeader: Array.from(cookieMap.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; '),
      csrfToken: postCsrfJson.csrfToken,
    };
  }

  async function seedDirectTransaction(params: {
    userId: string;
    accountId: string;
    instrumentId: string;
    type: ValidInvestmentTransactionType;
    transactionDate: string;
    createdAt?: string;
    notes?: string;
    quantity?: string;
    price?: string;
    netAmount?: string;
  }): Promise<string> {
    const client = await getRawPgClient();
    const res = await client.query(
      `INSERT INTO investment_transactions (
        user_id, investment_account_id, instrument_id,
        transaction_type, transaction_date,
        quantity, price, gross_amount, fees, taxes, net_amount, notes,
        created_at, updated_at
      ) VALUES (
        $1, $2, $3,
        $4, $5,
        $6, $7, $8, '0', '0', $8, $9,
        COALESCE($10::timestamptz, NOW()), COALESCE($10::timestamptz, NOW())
      ) RETURNING id`,
      [
        params.userId,
        params.accountId,
        params.instrumentId,
        params.type,
        params.transactionDate,
        params.quantity ?? '10',
        params.price ?? '100',
        params.netAmount ?? '1000',
        params.notes ?? null,
        params.createdAt ?? null,
      ]
    );
    return res.rows[0].id as string;
  }

  before(async () => {
    await closeDb();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-2b4-step1-'));
    delete process.env.DATABASE_URL;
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
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;

    userA = await registerAndLogin('batch2b4_user_a@example.com', 'User Alpha');
    userB = await registerAndLogin('batch2b4_user_b@example.com', 'User Beta');

    const accA1 = await InvestmentAccountsService.createAccount(userA.userId, {
      name: 'Zerodha Primary',
      platform: 'Zerodha',
      accountType: 'BROKER',
      currency: 'INR',
    });
    accountA1Id = accA1.id;

    const accA2 = await InvestmentAccountsService.createAccount(userA.userId, {
      name: 'Legacy Groww Archived',
      platform: 'Groww',
      accountType: 'BROKER',
      currency: 'INR',
    });
    accountA2ArchivedId = accA2.id;

    const accB1 = await InvestmentAccountsService.createAccount(userB.userId, {
      name: 'Beta Broker',
      platform: 'Upstox',
      accountType: 'BROKER',
      currency: 'INR',
    });
    accountB1Id = accB1.id;

    const infy = await InvestmentInstrumentsService.createInstrument(userA.userId, {
      name: 'Infosys Limited',
      symbol: 'INFY',
      instrumentType: 'STOCK',
      exchange: 'NSE',
      currency: 'INR',
    });
    instInfyId = infy.id;

    const tcs = await InvestmentInstrumentsService.createInstrument(userA.userId, {
      name: 'Tata Consultancy Services',
      symbol: 'TCS',
      instrumentType: 'STOCK',
      exchange: 'NSE',
      currency: 'INR',
    });
    instTcsId = tcs.id;

    const special = await InvestmentInstrumentsService.createInstrument(userA.userId, {
      name: 'Alpha 50% Growth_Fund',
      symbol: 'ALP_50',
      instrumentType: 'MUTUAL_FUND',
      exchange: 'NSE',
      currency: 'INR',
    });
    instSpecialId = special.id;

    const betaInst = await InvestmentInstrumentsService.createInstrument(userB.userId, {
      name: 'Secret Beta Holding',
      symbol: 'BETAONLY',
      instrumentType: 'STOCK',
      exchange: 'NSE',
      currency: 'INR',
    });
    instUserBId = betaInst.id;

    // Seed all 13 canonical transaction types for User A (13 rows)
    const typesToSeed = [...VALID_INVESTMENT_TRANSACTION_TYPES];
    for (let idx = 0; idx < typesToSeed.length; idx++) {
      const txType = typesToSeed[idx];
      const day = String(idx + 1).padStart(2, '0');
      const useArchivedAccount = txType === 'MERGER';
      const instId =
        txType === 'DIVIDEND'
          ? instTcsId
          : txType === 'OTHER'
            ? instSpecialId
            : instInfyId;
      await seedDirectTransaction({
        userId: userA.userId,
        accountId: useArchivedAccount ? accountA2ArchivedId : accountA1Id,
        instrumentId: instId,
        type: txType,
        transactionDate: `2026-01-${day}T10:00:00.000Z`,
        createdAt: `2026-01-${day}T10:00:00.000Z`,
        notes:
          txType === 'OTHER'
            ? 'Special 100% literal_wildcard note'
            : `UniqueNote_${txType}_Marker`,
      });
    }

    // Archive accountA2 after seeding its historical MERGER transaction
    await InvestmentAccountsService.archiveAccount(userA.userId, accountA2ArchivedId);

    // Seed 5 transactions sharing the EXACT same transaction_date and created_at
    // to verify deterministic tx.id DESC tie-breaker ordering across pages.
    const identicalTs = '2026-02-15T09:30:00.000Z';
    for (let i = 0; i < 5; i++) {
      const id = await seedDirectTransaction({
        userId: userA.userId,
        accountId: accountA1Id,
        instrumentId: instTcsId,
        type: 'BUY',
        transactionDate: identicalTs,
        createdAt: identicalTs,
        notes: `TieBreakBatch_${i}`,
      });
      sameTimestampTxIds.push(id);
    }

    // Seed User B transaction with distinctive instrument + notes for isolation testing
    await seedDirectTransaction({
      userId: userB.userId,
      accountId: accountB1Id,
      instrumentId: instUserBId,
      type: 'BUY',
      transactionDate: '2026-03-01T10:00:00.000Z',
      notes: 'ConfidentialUserBNote999',
    });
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

  // ============================================================================
  // Pagination Tests (1 - 10)
  // ============================================================================

  it('1. applies default limit=50 and offset=0 with consistent pagination metadata', async () => {
    const res = await apiRequest('GET', '/api/investments/transactions');
    assert.equal(res.status, 200);
    assert.equal(res.json.success, true);
    assert.equal(res.json.data.total, 18); // 13 canonical types + 5 tie-breaker rows
    assert.equal(res.json.data.items.length, 18);
    assert.equal(res.json.data.limit, 50);
    assert.equal(res.json.data.offset, 0);
    assert.equal(res.json.data.page, 1);
    assert.equal(res.json.data.totalPages, 1);
  });

  it('2. supports valid page-based pagination with exact offset and non-overlapping pages', async () => {
    const seen = new Set<string>();
    const page1 = await apiRequest('GET', '/api/investments/transactions?page=1&limit=5');
    const page2 = await apiRequest('GET', '/api/investments/transactions?page=2&limit=5');
    const page3 = await apiRequest('GET', '/api/investments/transactions?page=3&limit=5');
    const page4 = await apiRequest('GET', '/api/investments/transactions?page=4&limit=5');

    assert.equal(page1.status, 200);
    assert.equal(page2.status, 200);
    assert.equal(page3.status, 200);
    assert.equal(page4.status, 200);

    assert.equal(page1.json.data.page, 1);
    assert.equal(page1.json.data.offset, 0);
    assert.equal(page1.json.data.limit, 5);
    assert.equal(page1.json.data.total, 18);
    assert.equal(page1.json.data.totalPages, 4);
    assert.equal(page1.json.data.items.length, 5);

    assert.equal(page2.json.data.page, 2);
    assert.equal(page2.json.data.offset, 5);
    assert.equal(page2.json.data.items.length, 5);

    assert.equal(page3.json.data.page, 3);
    assert.equal(page3.json.data.offset, 10);
    assert.equal(page3.json.data.items.length, 5);

    assert.equal(page4.json.data.page, 4);
    assert.equal(page4.json.data.offset, 15);
    assert.equal(page4.json.data.items.length, 3);

    for (const p of [page1, page2, page3, page4]) {
      for (const item of p.json.data.items) {
        assert.equal(seen.has(item.id), false, `Duplicate row across pages: ${item.id}`);
        seen.add(item.id);
      }
    }
    assert.equal(seen.size, 18);
  });

  it('3. preserves explicit offset compatibility when page is omitted', async () => {
    const full = await apiRequest('GET', '/api/investments/transactions?limit=50');
    const sliced = await apiRequest('GET', '/api/investments/transactions?limit=4&offset=6');

    assert.equal(sliced.status, 200);
    assert.equal(sliced.json.data.limit, 4);
    assert.equal(sliced.json.data.offset, 6);
    assert.equal(sliced.json.data.page, 2); // floor(6 / 4) + 1
    assert.equal(sliced.json.data.total, 18);
    assert.equal(sliced.json.data.totalPages, 5);
    assert.deepEqual(
      sliced.json.data.items.map((r: any) => r.id),
      full.json.data.items.slice(6, 10).map((r: any) => r.id)
    );
  });

  it('4. enforces deterministic precedence: page overrides offset when both are supplied, while still validating both', async () => {
    const full = await apiRequest('GET', '/api/investments/transactions?limit=50');
    const bothValid = await apiRequest(
      'GET',
      '/api/investments/transactions?page=3&limit=4&offset=0'
    );
    assert.equal(bothValid.status, 200);
    assert.equal(bothValid.json.data.page, 3);
    assert.equal(bothValid.json.data.offset, 8); // (3 - 1) * 4, overriding offset=0
    assert.deepEqual(
      bothValid.json.data.items.map((r: any) => r.id),
      full.json.data.items.slice(8, 12).map((r: any) => r.id)
    );

    // Invalid offset must still fail with HTTP 400 even when valid page is provided
    const invalidOffsetWithPage = await apiRequest(
      'GET',
      '/api/investments/transactions?page=2&limit=4&offset=-1'
    );
    assert.equal(invalidOffsetWithPage.status, 400);
    assert.equal(invalidOffsetWithPage.json.success, false);
  });

  it('5. rejects invalid page values with HTTP 400', async () => {
    for (const bad of ['0', '-1', '-100', '1.5', 'abc', '', '%20', '%2B1', '10000001']) {
      const res = await apiRequest('GET', `/api/investments/transactions?page=${bad}`);
      assert.equal(res.status, 400, `Expected 400 for page=${bad}, got ${res.status}`);
      assert.equal(res.json.success, false);
      assert.equal(typeof res.json.error, 'string');
    }
  });

  it('6. rejects invalid limit values with HTTP 400', async () => {
    for (const bad of ['0', '-1', '-5', '101', '500', '10.5', 'abc', '', '%20', '%2B10']) {
      const res = await apiRequest('GET', `/api/investments/transactions?limit=${bad}`);
      assert.equal(res.status, 400, `Expected 400 for limit=${bad}, got ${res.status}`);
      assert.equal(res.json.success, false);
      assert.equal(typeof res.json.error, 'string');
    }
  });

  it('7. rejects invalid offset values with HTTP 400', async () => {
    for (const bad of ['-1', '-50', '0.5', 'xyz', '', '%20', '%2B0', '1000000001']) {
      const res = await apiRequest('GET', `/api/investments/transactions?offset=${bad}`);
      assert.equal(res.status, 400, `Expected 400 for offset=${bad}, got ${res.status}`);
      assert.equal(res.json.success, false);
      assert.equal(typeof res.json.error, 'string');
    }
  });

  it('8. rejects repeated array query parameters with HTTP 400', async () => {
    const cases = [
      '/api/investments/transactions?limit=10&limit=20',
      '/api/investments/transactions?page=1&page=2',
      '/api/investments/transactions?offset=0&offset=5',
      '/api/investments/transactions?search=INFY&search=TCS',
      `/api/investments/transactions?investmentAccountId=${accountA1Id}&investmentAccountId=${accountA1Id}`,
      `/api/investments/transactions?instrumentId=${instInfyId}&instrumentId=${instTcsId}`,
    ];
    for (const url of cases) {
      const res = await apiRequest('GET', url);
      assert.equal(res.status, 400, `Expected 400 for ${url}, got ${res.status}`);
      assert.equal(res.json.success, false);
    }
  });

  it('9. returns mathematically consistent metadata for zero-result pagination', async () => {
    const res = await apiRequest(
      'GET',
      '/api/investments/transactions?search=NoMatchingInstrumentXYZ987&page=1&limit=10'
    );
    assert.equal(res.status, 200);
    assert.equal(res.json.success, true);
    assert.deepEqual(res.json.data.items, []);
    assert.equal(res.json.data.total, 0);
    assert.equal(res.json.data.limit, 10);
    assert.equal(res.json.data.offset, 0);
    assert.equal(res.json.data.page, 1);
    assert.equal(res.json.data.totalPages, 1);
  });

  it('10. guarantees stable deterministic tx.id DESC ordering for identical timestamps across page boundaries', async () => {
    const expectedTieOrder = [...sameTimestampTxIds].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));

    // The 5 tie-breaker rows have transaction_date 2026-02-15, newest among all User A rows
    const p1 = await apiRequest('GET', '/api/investments/transactions?page=1&limit=2');
    const p2 = await apiRequest('GET', '/api/investments/transactions?page=2&limit=2');
    const p3 = await apiRequest('GET', '/api/investments/transactions?page=3&limit=2');

    assert.equal(p1.status, 200);
    assert.equal(p2.status, 200);
    assert.equal(p3.status, 200);

    const firstFiveIds = [
      ...p1.json.data.items.map((r: any) => r.id),
      ...p2.json.data.items.map((r: any) => r.id),
      p3.json.data.items[0].id,
    ];
    assert.deepEqual(firstFiveIds, expectedTieOrder);
  });

  // ============================================================================
  // Search Tests (11 - 16)
  // ============================================================================

  it('11. searches by instrument name case-insensitively', async () => {
    const res = await apiRequest('GET', '/api/investments/transactions?search=consultancy');
    assert.equal(res.status, 200);
    assert.equal(res.json.data.total, 6); // 1 DIVIDEND + 5 TieBreakBatch BUY on TCS
    assert.equal(res.json.data.items.length, 6);
    for (const item of res.json.data.items) {
      assert.equal(item.instrumentName, 'Tata Consultancy Services');
    }
  });

  it('12. searches by instrument symbol case-insensitively', async () => {
    const res = await apiRequest('GET', '/api/investments/transactions?search=infy');
    assert.equal(res.status, 200);
    assert.equal(res.json.data.total, 11); // 13 canonical - 1 TCS DIVIDEND - 1 ALP_50 OTHER
    assert.equal(res.json.data.items.length, 11);
    for (const item of res.json.data.items) {
      assert.equal(item.symbol, 'INFY');
    }
  });

  it('13. searches by transaction notes case-insensitively', async () => {
    const res = await apiRequest(
      'GET',
      '/api/investments/transactions?search=uniquEnoTe_spin_off_marker'
    );
    assert.equal(res.status, 200);
    assert.equal(res.json.data.total, 1);
    assert.equal(res.json.data.items.length, 1);
    assert.equal(res.json.data.items[0].transactionType, 'SPIN_OFF');
  });

  it('14. keeps countQuery total identical to paginated filtered rows when search + pagination combine', async () => {
    const p1 = await apiRequest(
      'GET',
      '/api/investments/transactions?search=TieBreakBatch&page=1&limit=2'
    );
    const p2 = await apiRequest(
      'GET',
      '/api/investments/transactions?search=TieBreakBatch&page=2&limit=2'
    );
    const p3 = await apiRequest(
      'GET',
      '/api/investments/transactions?search=TieBreakBatch&page=3&limit=2'
    );

    assert.equal(p1.status, 200);
    assert.equal(p2.status, 200);
    assert.equal(p3.status, 200);

    assert.equal(p1.json.data.total, 5);
    assert.equal(p1.json.data.totalPages, 3);
    assert.equal(p1.json.data.items.length, 2);
    assert.equal(p2.json.data.items.length, 2);
    assert.equal(p3.json.data.items.length, 1);
  });

  it('15. enforces strict user scoping on search queries', async () => {
    // User A searching for User B's symbol and notes gets 0 results
    const aSearchB = await apiRequest('GET', '/api/investments/transactions?search=BETAONLY', {
      auth: userA,
    });
    assert.equal(aSearchB.status, 200);
    assert.equal(aSearchB.json.data.total, 0);
    assert.equal(aSearchB.json.data.items.length, 0);

    const aSearchBNote = await apiRequest(
      'GET',
      '/api/investments/transactions?search=ConfidentialUserBNote999',
      { auth: userA }
    );
    assert.equal(aSearchBNote.status, 200);
    assert.equal(aSearchBNote.json.data.total, 0);

    // User B searching for User A's symbol gets 0 results, while finding their own
    const bSearchA = await apiRequest('GET', '/api/investments/transactions?search=INFY', {
      auth: userB,
    });
    assert.equal(bSearchA.status, 200);
    assert.equal(bSearchA.json.data.total, 0);

    const bSearchOwn = await apiRequest('GET', '/api/investments/transactions?search=BETAONLY', {
      auth: userB,
    });
    assert.equal(bSearchOwn.status, 200);
    assert.equal(bSearchOwn.json.data.total, 1);
  });

  it('16. safely parameterizes SQL injection payloads and escapes literal LIKE wildcards (% and _)', async () => {
    const sqli = encodeURIComponent("' OR '1'='1' -- ; DROP TABLE investment_transactions;");
    const resSqli = await apiRequest('GET', `/api/investments/transactions?search=${sqli}`);
    assert.equal(resSqli.status, 200);
    assert.equal(resSqli.json.data.total, 0);
    assert.equal(resSqli.json.data.items.length, 0);

    // Literal '%' must only match the instrument/note actually containing '%', NOT all 18 rows
    const resPercent = await apiRequest(
      'GET',
      `/api/investments/transactions?search=${encodeURIComponent('50%')}`
    );
    assert.equal(resPercent.status, 200);
    assert.equal(resPercent.json.data.total, 1);
    assert.equal(resPercent.json.data.items[0].symbol, 'ALP_50');

    // Literal '_' must match 'literal_wildcard' only, NOT arbitrary single characters
    const resUnderscore = await apiRequest(
      'GET',
      `/api/investments/transactions?search=${encodeURIComponent('literal_wildcard')}`
    );
    assert.equal(resUnderscore.status, 200);
    assert.equal(resUnderscore.json.data.total, 1);
    assert.equal(resUnderscore.json.data.items[0].transactionType, 'OTHER');
  });

  // ============================================================================
  // Canonical Transaction Type Tests (17 - 21)
  // ============================================================================

  it('17. accepts every one of the 13 canonical transaction types', async () => {
    assert.equal(VALID_INVESTMENT_TRANSACTION_TYPES.length, 13);

    for (const txType of VALID_INVESTMENT_TRANSACTION_TYPES) {
      const res = await apiRequest(
        'GET',
        `/api/investments/transactions?transactionType=${txType}`
      );
      assert.equal(res.status, 200, `Expected 200 for transactionType=${txType}`);
      assert.equal(res.json.success, true);
      const expectedCount = txType === 'BUY' ? 6 : 1; // 1 seeded + 5 tie-breaker BUY rows
      assert.equal(
        res.json.data.total,
        expectedCount,
        `Unexpected count for transactionType=${txType}`
      );
      for (const item of res.json.data.items) {
        assert.equal(item.transactionType, txType);
      }
    }
  });

  it('18. normalizes lowercase and surrounding-whitespace valid transaction types', async () => {
    const variants: Array<[string, ValidInvestmentTransactionType]> = [
      ['buy', 'BUY'],
      ['  sell  ', 'SELL'],
      [' rights_issue ', 'RIGHTS_ISSUE'],
      ['Spin_Off', 'SPIN_OFF'],
      ['  demerger', 'DEMERGER'],
    ];

    for (const [raw, canonical] of variants) {
      const res = await apiRequest(
        'GET',
        `/api/investments/transactions?transactionType=${encodeURIComponent(raw)}`
      );
      assert.equal(res.status, 200, `Expected 200 for raw="${raw}"`);
      assert.ok(res.json.data.total >= 1);
      for (const item of res.json.data.items) {
        assert.equal(item.transactionType, canonical);
      }
    }
  });

  it('19. rejects unsupported or blank transaction types with HTTP 400 (never coerces to OTHER)', async () => {
    for (const invalid of ['TRANSFER', 'DEPOSIT', 'UNKNOWN_TYPE', 'CASH', '', '   ']) {
      const res = await apiRequest(
        'GET',
        `/api/investments/transactions?transactionType=${encodeURIComponent(invalid)}`
      );
      assert.equal(res.status, 400, `Expected 400 for transactionType="${invalid}"`);
      assert.equal(res.json.success, false);
      assert.equal(typeof res.json.error, 'string');
    }

    // Direct service-level guard also rejects unsupported transaction types
    await assert.rejects(
      () =>
        InvestmentTransactionsService.listTransactions(userA.userId, {
          transactionType: 'INVALID_TYPE',
        }),
      /Unsupported transactionType/
    );
  });

  it('20. rejects repeated/array transactionType query values with HTTP 400', async () => {
    const res = await apiRequest(
      'GET',
      '/api/investments/transactions?transactionType=BUY&transactionType=SELL'
    );
    assert.equal(res.status, 400);
    assert.equal(res.json.success, false);
  });

  it('21. preserves corporate action history and archived account transaction queryability', async () => {
    const corporateActionTypes: ValidInvestmentTransactionType[] = [
      'BONUS',
      'SPLIT',
      'RIGHTS_ISSUE',
      'RIGHTS_SUBSCRIPTION',
      'MERGER',
      'DEMERGER',
      'SPIN_OFF',
    ];

    for (const caType of corporateActionTypes) {
      const res = await apiRequest(
        'GET',
        `/api/investments/transactions?transactionType=${caType}`
      );
      assert.equal(res.status, 200);
      assert.equal(res.json.data.total, 1, `Expected 1 ${caType} historical row`);
      assert.equal(res.json.data.items[0].transactionType, caType);
    }

    // Archived account MERGER transaction remains filterable by investmentAccountId
    const archivedAccRes = await apiRequest(
      'GET',
      `/api/investments/transactions?investmentAccountId=${accountA2ArchivedId}`
    );
    assert.equal(archivedAccRes.status, 200);
    assert.equal(archivedAccRes.json.data.total, 1);
    assert.equal(archivedAccRes.json.data.items[0].transactionType, 'MERGER');
  });
});

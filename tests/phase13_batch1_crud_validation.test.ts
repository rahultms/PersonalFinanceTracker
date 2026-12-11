/**
 * Phase 13 — Step 2 (Batch 1): Blocking Core CRUD & Validation Parity Regression Suite
 *
 * Covers the five Batch 1 findings end-to-end against live Express routes,
 * Zod validation, service layer, and isolated temporary embedded PGlite DB:
 *  - CRIT-01: Negative opening balance for CREDIT_CARD accounts (and non-negative guard for others)
 *  - CRIT-02: WALLET account type create/update support
 *  - HIGH-01: Account institution persistence across create, update, clear, and read-back
 *  - HIGH-02: Nullable Asset purchaseValue & purchaseDate (omitted, explicit null, valid, update)
 *  - MED-01:  Liability update CREDIT_CARD rejection & empty/invalid interestRate handling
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
  process.env.JWT_SECRET || 'phase13_batch1_crud_validation_jwt_secret_minimum_64_characters_long';
process.env.AUTH_COOKIE_SECURE = 'false';
process.env.AUTH_COOKIE_SAMESITE = 'lax';
process.env.ALLOW_BEARER_AUTH_FALLBACK = 'false';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { closeDb, getRawPgClient, initDb } from '../backend/src/db/index.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { createApp } from '../backend/src/app.ts';
import { resetAllRateLimiters } from '../backend/src/middleware/rate-limit.middleware.ts';
import { AccountsService } from '../backend/src/services/accounts.service.ts';
import { LiabilitiesService } from '../backend/src/services/liabilities.service.ts';
import { ToastProvider } from '../frontend/src/components/common/Toast.tsx';
import { AccountModal } from '../frontend/src/features/accounts/components/AccountModal.tsx';
import { AssetModal } from '../frontend/src/features/assets/components/AssetModal.tsx';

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

describe('Phase 13 — Batch 1: Core CRUD & Validation Parity Regression Suite', () => {
  let tmpDir: string;
  let server: http.Server;
  let baseUrl: string;
  let session: AuthSession;

  async function apiRequest(
    method: string,
    urlPath: string,
    options: {
      auth?: AuthSession | null;
      body?: unknown;
      includeCsrf?: boolean;
    } = {}
  ): Promise<{ status: number; json: any }> {
    const auth = options.auth === undefined ? session : options.auth;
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

  async function registerAndAuthenticate(email: string, name: string): Promise<AuthSession> {
    const csrfRes = await fetch(`${baseUrl}/api/auth/csrf`, {
      method: 'GET',
      headers: { Origin: baseUrl },
    });
    assert.strictEqual(csrfRes.status, 200);
    const csrfJson = (await csrfRes.json()) as { csrfToken: string };
    const preAuthCookies = getSetCookies(csrfRes.headers).map((c) => c.split(';')[0]);

    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        Origin: baseUrl,
        'Content-Type': 'application/json',
        Cookie: preAuthCookies.join('; '),
        'X-CSRF-Token': csrfJson.csrfToken,
      },
      body: JSON.stringify({
        name,
        email,
        password: 'Batch1StrongPassword!99',
        currency: 'INR',
      }),
    });
    assert.strictEqual(regRes.status, 201, `Expected 201 register, got ${regRes.status}`);
    const regJson = (await regRes.json()) as { data: { user: { id: string } } };

    const authCookies = getSetCookies(regRes.headers).map((c) => c.split(';')[0]);
    const cookieHeader = authCookies.join('; ');

    const authCsrfRes = await fetch(`${baseUrl}/api/auth/csrf`, {
      method: 'GET',
      headers: { Origin: baseUrl, Cookie: cookieHeader },
    });
    assert.strictEqual(authCsrfRes.status, 200);
    const authCsrfJson = (await authCsrfRes.json()) as { csrfToken: string };

    const refreshedCookies = getSetCookies(authCsrfRes.headers).map((c) => c.split(';')[0]);
    const mergedMap = new Map<string, string>();
    for (const c of [...authCookies, ...refreshedCookies]) {
      const eq = c.indexOf('=');
      if (eq > 0) mergedMap.set(c.slice(0, eq), c);
    }

    return {
      userId: regJson.data.user.id,
      email,
      cookieHeader: Array.from(mergedMap.values()).join('; '),
      csrfToken: authCsrfJson.csrfToken,
    };
  }

  before(async () => {
    await closeDb();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-phase13-batch1-'));
    delete process.env.DATABASE_URL;

    await initDb({ dataDir: tmpDir });
    await runMigrations();
    // Verify migration idempotency (second run succeeds cleanly)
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

    session = await registerAndAuthenticate('batch1-user@example.com', 'Batch 1 User');
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // =========================================================================
  // CRIT-01: Negative Opening Balance for Credit Cards
  // =========================================================================
  describe('CRIT-01: Credit Card Negative Opening Balance', () => {
    it('allows valid negative opening balance for CREDIT_CARD and preserves Decimal.js precision', async () => {
      const createRes = await apiRequest('POST', '/api/accounts', {
        body: {
          name: 'HDFC Infinia Credit Card',
          type: 'CREDIT_CARD',
          institution: 'HDFC Bank',
          openingBalance: '-12543.75',
          currency: 'INR',
        },
      });

      assert.strictEqual(createRes.status, 201, `Expected 201, got ${createRes.status}: ${JSON.stringify(createRes.json)}`);
      assert.strictEqual(createRes.json.data.type, 'CREDIT_CARD');
      assert.strictEqual(createRes.json.data.openingBalance, '-12543.75');
      assert.strictEqual(createRes.json.data.currentBalance, '-12543.75');

      // Verify Net Worth treats negative credit card balance as creditCardDebt
      const nwRes = await apiRequest('GET', '/api/net-worth/summary');
      assert.strictEqual(nwRes.status, 200);
      assert.strictEqual(nwRes.json.data.creditCardDebt, '12543.75');
      assert.strictEqual(nwRes.json.data.totalLiabilities, '12543.75');
      assert.strictEqual(nwRes.json.data.netWorth, '-12543.75');
    });

    it('allows zero and positive opening balance for CREDIT_CARD', async () => {
      const zeroRes = await apiRequest('POST', '/api/accounts', {
        body: {
          name: 'Zero Due Card',
          type: 'CREDIT_CARD',
          openingBalance: '0.00',
        },
      });
      assert.strictEqual(zeroRes.status, 201);
      assert.strictEqual(zeroRes.json.data.openingBalance, '0.00');

      const posRes = await apiRequest('POST', '/api/accounts', {
        body: {
          name: 'Overpaid Card',
          type: 'CREDIT_CARD',
          openingBalance: '1500.25',
        },
      });
      assert.strictEqual(posRes.status, 201);
      assert.strictEqual(posRes.json.data.openingBalance, '1500.25');
    });

    it('rejects negative opening balance for non-credit-card account types (BANK, CASH, WALLET, OTHER)', async () => {
      for (const accountType of ['BANK', 'CASH', 'WALLET', 'OTHER']) {
        const res = await apiRequest('POST', '/api/accounts', {
          body: {
            name: `Negative ${accountType}`,
            type: accountType,
            openingBalance: '-500.00',
          },
        });
        assert.strictEqual(res.status, 400, `Expected 400 for negative ${accountType}, got ${res.status}`);
        assert.strictEqual(res.json.success, false);
      }

      // Service-level guard check as well
      await assert.rejects(
        () =>
          AccountsService.createAccount(session.userId, {
            name: 'Direct Negative Bank',
            type: 'BANK',
            openingBalance: '-100.00',
          }),
        /non-negative/i
      );
    });

    it('rejects invalid / non-numeric opening balances for CREDIT_CARD and other accounts', async () => {
      for (const badBalance of ['', '   ', 'abc', 'NaN', 'Infinity', '--500']) {
        const res = await apiRequest('POST', '/api/accounts', {
          body: {
            name: 'Invalid Balance CC',
            type: 'CREDIT_CARD',
            openingBalance: badBalance,
          },
        });
        assert.strictEqual(res.status, 400, `Expected 400 for openingBalance="${badBalance}", got ${res.status}`);
      }
    });
  });

  // =========================================================================
  // CRIT-02: WALLET Account Type
  // =========================================================================
  describe('CRIT-02: WALLET Account Type Support', () => {
    it('creates and updates WALLET accounts without rejection or type conversion', async () => {
      const createRes = await apiRequest('POST', '/api/accounts', {
        body: {
          name: 'Amazon Pay UPI Wallet',
          type: 'WALLET',
          institution: 'Amazon Pay',
          openingBalance: '3250.50',
          currency: 'INR',
        },
      });

      assert.strictEqual(createRes.status, 201, `Expected 201, got ${createRes.status}: ${JSON.stringify(createRes.json)}`);
      assert.strictEqual(createRes.json.data.type, 'WALLET');
      assert.strictEqual(createRes.json.data.openingBalance, '3250.50');
      assert.strictEqual(createRes.json.data.currentBalance, '3250.50');

      const walletId = createRes.json.data.id;

      // Read-back verification
      const getRes = await apiRequest('GET', `/api/accounts/${walletId}`);
      assert.strictEqual(getRes.status, 200);
      assert.strictEqual(getRes.json.data.type, 'WALLET');

      // Update WALLET account
      const updateRes = await apiRequest('PUT', `/api/accounts/${walletId}`, {
        body: {
          name: 'Amazon Pay Balance',
          type: 'WALLET',
          institution: 'Amazon India',
        },
      });
      assert.strictEqual(updateRes.status, 200);
      assert.strictEqual(updateRes.json.data.type, 'WALLET');
      assert.strictEqual(updateRes.json.data.name, 'Amazon Pay Balance');

      // Create OTHER account and convert to WALLET via PUT
      const otherRes = await apiRequest('POST', '/api/accounts', {
        body: {
          name: 'Paytm Stash',
          type: 'OTHER',
          openingBalance: '1000.00',
        },
      });
      assert.strictEqual(otherRes.status, 201);

      const convertRes = await apiRequest('PUT', `/api/accounts/${otherRes.json.data.id}`, {
        body: { type: 'WALLET' },
      });
      assert.strictEqual(convertRes.status, 200);
      assert.strictEqual(convertRes.json.data.type, 'WALLET');
    });

    it('keeps existing account types working and rejects unknown account types', async () => {
      const bankRes = await apiRequest('POST', '/api/accounts', {
        body: { name: 'SBI Savings', type: 'BANK', openingBalance: '10000.00' },
      });
      assert.strictEqual(bankRes.status, 201);
      assert.strictEqual(bankRes.json.data.type, 'BANK');

      const invalidRes = await apiRequest('POST', '/api/accounts', {
        body: { name: 'Bad Type', type: 'CRYPTO_EXCHANGE', openingBalance: '100.00' },
      });
      assert.strictEqual(invalidRes.status, 400);
    });
  });

  // =========================================================================
  // HIGH-01: Account Institution Persistence
  // =========================================================================
  describe('HIGH-01: Account Institution Persistence', () => {
    it('persists institution through create, read-back, update, and explicit clearing to null', async () => {
      const createRes = await apiRequest('POST', '/api/accounts', {
        body: {
          name: 'Salary Checking',
          type: 'BANK',
          institution: '  HDFC Bank Ltd.  ',
          openingBalance: '50000.00',
        },
      });
      assert.strictEqual(createRes.status, 201);
      assert.strictEqual(createRes.json.data.institution, 'HDFC Bank Ltd.');
      const accountId = createRes.json.data.id;

      // Read-back via GET by id and GET list
      const getByIdRes = await apiRequest('GET', `/api/accounts/${accountId}`);
      assert.strictEqual(getByIdRes.status, 200);
      assert.strictEqual(getByIdRes.json.data.institution, 'HDFC Bank Ltd.');

      const listRes = await apiRequest('GET', '/api/accounts');
      assert.strictEqual(listRes.status, 200);
      const found = listRes.json.data.find((a: any) => a.id === accountId);
      assert.ok(found);
      assert.strictEqual(found.institution, 'HDFC Bank Ltd.');

      // Update institution
      const updateRes = await apiRequest('PUT', `/api/accounts/${accountId}`, {
        body: { institution: 'ICICI Bank' },
      });
      assert.strictEqual(updateRes.status, 200);
      assert.strictEqual(updateRes.json.data.institution, 'ICICI Bank');

      // Clear institution with null
      const clearNullRes = await apiRequest('PUT', `/api/accounts/${accountId}`, {
        body: { institution: null },
      });
      assert.strictEqual(clearNullRes.status, 200);
      assert.strictEqual(clearNullRes.json.data.institution, null);

      // Re-set then clear via whitespace string -> normalized to null
      await apiRequest('PUT', `/api/accounts/${accountId}`, {
        body: { institution: 'Axis Bank' },
      });
      const clearBlankRes = await apiRequest('PUT', `/api/accounts/${accountId}`, {
        body: { institution: '   ' },
      });
      assert.strictEqual(clearBlankRes.status, 200);
      assert.strictEqual(clearBlankRes.json.data.institution, null);

      // Reject excessively long institution names
      const tooLongRes = await apiRequest('POST', '/api/accounts', {
        body: {
          name: 'Long Inst Account',
          type: 'BANK',
          institution: 'X'.repeat(121),
          openingBalance: '0.00',
        },
      });
      assert.strictEqual(tooLongRes.status, 400);
    });
  });

  // =========================================================================
  // HIGH-02: Nullable Asset purchaseValue & purchaseDate
  // =========================================================================
  describe('HIGH-02: Nullable Asset Purchase Fields', () => {
    it('confirms assets.purchase_value and assets.purchase_date are nullable in database schema', async () => {
      const client = await getRawPgClient();
      const res = await client.query(`
        SELECT column_name, is_nullable, column_default
        FROM information_schema.columns
        WHERE table_name = 'assets'
          AND column_name IN ('purchase_value', 'purchase_date')
        ORDER BY column_name
      `);
      assert.strictEqual(res.rows.length, 2);
      for (const row of res.rows) {
        assert.strictEqual(row.is_nullable, 'YES', `${row.column_name} must be nullable`);
        assert.strictEqual(row.column_default, null, `${row.column_name} must not substitute a default`);
      }
    });

    it('creates assets with omitted purchaseValue/purchaseDate and preserves null without substituting zero or today', async () => {
      const createRes = await apiRequest('POST', '/api/assets', {
        body: {
          name: 'Inherited Ancestral Gold',
          assetType: 'GOLD',
          currentValue: '450000.00',
        },
      });
      assert.strictEqual(createRes.status, 201, `Expected 201, got ${createRes.status}: ${JSON.stringify(createRes.json)}`);
      assert.strictEqual(createRes.json.data.purchaseValue, null);
      assert.strictEqual(createRes.json.data.purchaseDate, null);
      assert.strictEqual(createRes.json.data.currentValue, '450000.00');

      const readRes = await apiRequest('GET', `/api/assets/${createRes.json.data.id}`);
      assert.strictEqual(readRes.status, 200);
      assert.strictEqual(readRes.json.data.purchaseValue, null);
      assert.strictEqual(readRes.json.data.purchaseDate, null);
    });

    it('creates assets with explicit null purchaseValue/purchaseDate and preserves null across updates', async () => {
      const createRes = await apiRequest('POST', '/api/assets', {
        body: {
          name: 'Family Silverware',
          assetType: 'GOLD',
          purchaseValue: null,
          currentValue: '75000.50',
          purchaseDate: null,
          notes: 'Gift',
        },
      });
      assert.strictEqual(createRes.status, 201);
      assert.strictEqual(createRes.json.data.purchaseValue, null);
      assert.strictEqual(createRes.json.data.purchaseDate, null);
      const assetId = createRes.json.data.id;

      // Partial update of unrelated field must keep null fields null
      const patchNameRes = await apiRequest('PUT', `/api/assets/${assetId}`, {
        body: { name: 'Family Silverware Set' },
      });
      assert.strictEqual(patchNameRes.status, 200);
      assert.strictEqual(patchNameRes.json.data.name, 'Family Silverware Set');
      assert.strictEqual(patchNameRes.json.data.purchaseValue, null);
      assert.strictEqual(patchNameRes.json.data.purchaseDate, null);

      // Verify Net Worth and Asset Allocation remain healthy with null purchase fields
      const nwRes = await apiRequest('GET', '/api/net-worth/summary');
      assert.strictEqual(nwRes.status, 200);
      const allocRes = await apiRequest('GET', '/api/net-worth/asset-allocation');
      assert.strictEqual(allocRes.status, 200);
    });

    it('supports valid purchaseValue/purchaseDate and allows explicitly clearing them back to null on update', async () => {
      const createRes = await apiRequest('POST', '/api/assets', {
        body: {
          name: 'MacBook Pro',
          assetType: 'ELECTRONICS',
          purchaseValue: '249900.75',
          currentValue: '190000.00',
          purchaseDate: '2025-03-10T00:00:00.000Z',
        },
      });
      assert.strictEqual(createRes.status, 201);
      assert.strictEqual(createRes.json.data.purchaseValue, '249900.75');
      assert.ok(String(createRes.json.data.purchaseDate).startsWith('2025-03-10'));
      const assetId = createRes.json.data.id;

      // Clear both optional fields back to null via PUT
      const clearRes = await apiRequest('PUT', `/api/assets/${assetId}`, {
        body: {
          purchaseValue: null,
          purchaseDate: null,
        },
      });
      assert.strictEqual(clearRes.status, 200);
      assert.strictEqual(clearRes.json.data.purchaseValue, null);
      assert.strictEqual(clearRes.json.data.purchaseDate, null);

      const readRes = await apiRequest('GET', `/api/assets/${assetId}`);
      assert.strictEqual(readRes.status, 200);
      assert.strictEqual(readRes.json.data.purchaseValue, null);
      assert.strictEqual(readRes.json.data.purchaseDate, null);
    });

    it('rejects invalid purchaseValue and invalid purchaseDate inputs with HTTP 400', async () => {
      const negVal = await apiRequest('POST', '/api/assets', {
        body: {
          name: 'Bad Cost Asset',
          assetType: 'OTHER',
          purchaseValue: '-50.00',
          currentValue: '100.00',
        },
      });
      assert.strictEqual(negVal.status, 400);

      const badDate = await apiRequest('POST', '/api/assets', {
        body: {
          name: 'Bad Date Asset',
          assetType: 'OTHER',
          currentValue: '100.00',
          purchaseDate: 'not-a-real-date',
        },
      });
      assert.strictEqual(badDate.status, 400);

      const emptyDate = await apiRequest('POST', '/api/assets', {
        body: {
          name: 'Empty Date Asset',
          assetType: 'OTHER',
          currentValue: '100.00',
          purchaseDate: '',
        },
      });
      assert.strictEqual(emptyDate.status, 400);
    });
  });

  // =========================================================================
  // MED-01: Liability Update Validation (CREDIT_CARD & Empty interestRate)
  // =========================================================================
  describe('MED-01: Liability Update Validation', () => {
    it('rejects updating a liability type to CREDIT_CARD at both API and service layers while preserving valid types', async () => {
      const createRes = await apiRequest('POST', '/api/liabilities', {
        body: {
          name: 'HDFC Home Loan',
          type: 'HOME_LOAN',
          principalAmount: '5000000.00',
          outstandingAmount: '4200000.00',
          interestRate: '8.65',
          emiAmount: '45000.00',
        },
      });
      assert.strictEqual(createRes.status, 201);
      const liabilityId = createRes.json.data.id;

      // Reject CREDIT_CARD via PUT API
      const badTypeRes = await apiRequest('PUT', `/api/liabilities/${liabilityId}`, {
        body: { type: 'CREDIT_CARD' },
      });
      assert.strictEqual(badTypeRes.status, 400);
      assert.match(
        String(badTypeRes.json.error),
        /Credit cards are tracked as accounts and cannot be added as separate liabilities/i
      );

      // Reject CREDIT_CARD directly at service layer
      await assert.rejects(
        () => LiabilitiesService.updateLiability(session.userId, liabilityId, { type: 'CREDIT_CARD' }),
        /Credit cards are tracked as accounts and cannot be added as separate liabilities/i
      );

      // Valid type transition remains allowed
      const validTypeRes = await apiRequest('PUT', `/api/liabilities/${liabilityId}`, {
        body: { type: 'PERSONAL_LOAN' },
      });
      assert.strictEqual(validTypeRes.status, 200);
      assert.strictEqual(validTypeRes.json.data.type, 'PERSONAL_LOAN');

      // Verify stored record is still valid and toggle-active works cleanly
      const toggleRes = await apiRequest('PATCH', `/api/liabilities/${liabilityId}/toggle-active`);
      assert.strictEqual(toggleRes.status, 200);
      assert.strictEqual(toggleRes.json.data.isActive, false);
    });

    it('rejects empty/whitespace/invalid interestRate with HTTP 400 instead of causing PostgreSQL 500 error', async () => {
      const createRes = await apiRequest('POST', '/api/liabilities', {
        body: {
          name: 'Axis Auto Loan',
          type: 'CAR_LOAN',
          principalAmount: '900000.00',
          outstandingAmount: '750000.00',
          interestRate: '9.15',
        },
      });
      assert.strictEqual(createRes.status, 201);
      const liabilityId = createRes.json.data.id;

      // Empty, whitespace, out-of-range, non-numeric interestRate on PUT must return 400 (never 500)
      for (const badRate of ['', '   ', '-0.5', '100.01', 'abc']) {
        const res = await apiRequest('PUT', `/api/liabilities/${liabilityId}`, {
          body: { interestRate: badRate },
        });
        assert.strictEqual(
          res.status,
          400,
          `Expected 400 for PUT interestRate="${badRate}", got ${res.status}: ${JSON.stringify(res.json)}`
        );
        assert.match(String(res.json.error), /Interest rate must be a valid percentage between 0 and 100/i);
      }

      // Service-level direct empty string guard check (never lets "" reach PG numeric column)
      await assert.rejects(
        () => LiabilitiesService.updateLiability(session.userId, liabilityId, { interestRate: '' }),
        /Interest rate must be a valid percentage between 0 and 100/i
      );

      // Existing interestRate must remain intact
      const getAfterBad = await apiRequest('GET', `/api/liabilities/${liabilityId}`);
      assert.strictEqual(getAfterBad.status, 200);
      assert.strictEqual(getAfterBad.json.data.interestRate, '9.15');

      // Omitting interestRate on PUT preserves existing interestRate
      const omitUpdate = await apiRequest('PUT', `/api/liabilities/${liabilityId}`, {
        body: { name: 'Axis Auto Loan Refinanced' },
      });
      assert.strictEqual(omitUpdate.status, 200);
      assert.strictEqual(omitUpdate.json.data.interestRate, '9.15');

      // Valid interestRate update works with Decimal precision
      const validUpdate = await apiRequest('PUT', `/api/liabilities/${liabilityId}`, {
        body: { interestRate: '8.75' },
      });
      assert.strictEqual(validUpdate.status, 200);
      assert.strictEqual(validUpdate.json.data.interestRate, '8.75');

      // Empty/whitespace interestRate on POST also returns 400 (while omitted defaults to 0.00)
      const emptyPostRes = await apiRequest('POST', '/api/liabilities', {
        body: {
          name: 'Empty Rate Loan',
          type: 'OTHER',
          principalAmount: '10000.00',
          outstandingAmount: '10000.00',
          interestRate: '',
        },
      });
      assert.strictEqual(emptyPostRes.status, 400);

      const omittedPostRes = await apiRequest('POST', '/api/liabilities', {
        body: {
          name: 'Zero Interest Family Loan',
          type: 'OTHER',
          principalAmount: '10000.00',
          outstandingAmount: '10000.00',
        },
      });
      assert.strictEqual(omittedPostRes.status, 201);
      assert.strictEqual(omittedPostRes.json.data.interestRate, '0.00');
    });
  });

  // =========================================================================
  // Frontend Modal Form Regression Checks (SSR Markup Verification)
  // =========================================================================
  describe('Frontend Modals: AccountModal & AssetModal Validation Parity', () => {
    it('AccountModal permits negative opening balance input and renders WALLET type and Institution field', () => {
      const html = renderToStaticMarkup(
        React.createElement(
          ToastProvider,
          null,
          React.createElement(AccountModal, {
            isOpen: true,
            onClose: () => {},
            onSuccess: () => {},
          })
        )
      );

      assert.ok(html.includes('value="WALLET"'), 'AccountModal must include WALLET option');
      assert.ok(html.includes('Institution / Bank'), 'AccountModal must render Institution input');
      assert.ok(html.includes('Opening Balance'), 'AccountModal must render Opening Balance input');
      assert.ok(!/min="0"/.test(html), 'Opening Balance input must not enforce min="0" blocking negative credit card dues');
    });

    it('AssetModal preserves null purchaseValue and purchaseDate as empty inputs without substituting zero or today', () => {
      const todayIso = new Date().toISOString().split('T')[0];

      // Create mode: optional purchase date must start blank (not today's date)
      const createHtml = renderToStaticMarkup(
        React.createElement(
          ToastProvider,
          null,
          React.createElement(AssetModal, {
            isOpen: true,
            onClose: () => {},
            onSuccess: () => {},
          })
        )
      );
      assert.ok(
        !createHtml.includes(`value="${todayIso}"`),
        'AssetModal create mode must not pre-fill optional Purchase Date with today'
      );

      // Edit mode with null purchaseValue & purchaseDate: both must remain empty
      const editHtml = renderToStaticMarkup(
        React.createElement(
          ToastProvider,
          null,
          React.createElement(AssetModal, {
            isOpen: true,
            onClose: () => {},
            onSuccess: () => {},
            assetToEdit: {
              id: '00000000-0000-0000-0000-000000000001',
              userId: '00000000-0000-0000-0000-000000000002',
              name: 'Heirloom Gold',
              assetType: 'GOLD',
              purchaseValue: null,
              currentValue: '150000.00',
              purchaseDate: null,
              notes: null,
              isActive: true,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
          })
        )
      );
      assert.ok(
        !editHtml.includes(`value="${todayIso}"`),
        'AssetModal edit mode must not replace null purchaseDate with today'
      );
      assert.ok(
        editHtml.includes('type="date"'),
        'AssetModal must render date input for Purchase Date'
      );
      assert.ok(
        editHtml.includes('value="150000.00"'),
        'AssetModal edit mode must preserve currentValue'
      );
    });
  });
});

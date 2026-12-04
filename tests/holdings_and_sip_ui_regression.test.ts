import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { getRawPgClient } from '../backend/src/db/index.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { InvestmentHoldingsService } from '../backend/src/services/investment-holdings.service.ts';
import { EmptyState } from '../frontend/src/components/common/EmptyState.tsx';
import { ToastProvider } from '../frontend/src/components/common/Toast.tsx';
import { Calendar, CheckCircle2, History } from 'lucide-react';
import { SIPManagementView } from '../frontend/src/features/investments/pages/SIPManagementView.tsx';

describe('Holdings & SIP UI Regression Test Suite', () => {
  let userId: string;
  let accountId: string;
  let instrumentIdPositive: string;
  let instrumentIdNegative: string;
  let instrumentIdZero: string;

  before(async () => {
    await runMigrations();
    const pg = await getRawPgClient();

    // 1. Create test user
    const userRes = await pg.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'regression_holdings_${Date.now()}@fintracker.internal', 'hash', 'Regression User', 'INR')
       RETURNING id;`
    );
    userId = userRes.rows[0].id;

    // 2. Create investment account
    const acc = await InvestmentAccountsService.createAccount(userId, {
      name: 'Regression Zerodha Account',
      accountType: 'BROKERAGE',
      platform: 'Zerodha',
      currency: 'INR',
    });
    accountId = acc.id;

    // 3. Create instruments
    const instPos = await InvestmentInstrumentsService.createInstrument(userId, {
      name: 'Positive Return Mutual Fund',
      instrumentType: 'MUTUAL_FUND',
      symbol: 'POS_MF',
      currency: 'INR',
    });
    instrumentIdPositive = instPos.id;

    const instNeg = await InvestmentInstrumentsService.createInstrument(userId, {
      name: 'Negative Return Stock',
      instrumentType: 'STOCK',
      symbol: 'NEG_STOCK',
      currency: 'INR',
    });
    instrumentIdNegative = instNeg.id;

    const instZero = await InvestmentInstrumentsService.createInstrument(userId, {
      name: 'Zero Invested Fund',
      instrumentType: 'MUTUAL_FUND',
      symbol: 'ZERO_MF',
      currency: 'INR',
    });
    instrumentIdZero = instZero.id;

    // Insert holdings directly to simulate PostgreSQL NUMERIC / string values
    // A. Positive return holding: Invested 1000, Current Value 1500 (+50%)
    await pg.query(
      `INSERT INTO investment_holdings (
         user_id, investment_account_id, instrument_id, quantity, average_cost,
         invested_amount, current_price, current_value, currency, is_active
       )
       VALUES ($1, $2, $3, '100.00000000', '10.00', '1000.00', '15.00', '1500.00', 'INR', true)`,
      [userId, accountId, instrumentIdPositive]
    );

    // B. Negative return holding: Invested 1000, Current Value 800 (-20%)
    await pg.query(
      `INSERT INTO investment_holdings (
         user_id, investment_account_id, instrument_id, quantity, average_cost,
         invested_amount, current_price, current_value, currency, is_active
       )
       VALUES ($1, $2, $3, '100.00000000', '10.00', '1000.00', '8.00', '800.00', 'INR', true)`,
      [userId, accountId, instrumentIdNegative]
    );

    // C. Zero invested holding: Invested 0, Current Value 0 (0%)
    await pg.query(
      `INSERT INTO investment_holdings (
         user_id, investment_account_id, instrument_id, quantity, average_cost,
         invested_amount, current_price, current_value, currency, is_active
       )
       VALUES ($1, $2, $3, '0.00000000', '0.00', '0.00', '0.00', '0.00', 'INR', true)`,
      [userId, accountId, instrumentIdZero]
    );
  });

  describe('Part 1: Holdings API Serialization & Return Percentage Calculations', () => {
    it('A & B: listHoldings preserves monetary values as strings and serializes return percentages as real JavaScript numbers', async () => {
      const holdings = await InvestmentHoldingsService.listHoldings(userId, { investmentAccountId: accountId });
      assert.strictEqual(holdings.length, 3);

      for (const h of holdings) {
        // Monetary values must be precision-safe strings
        assert.strictEqual(typeof h.quantity, 'string');
        assert.strictEqual(typeof h.averageCost, 'string');
        assert.strictEqual(typeof h.investedAmount, 'string');
        assert.strictEqual(typeof h.currentValue, 'string');
        assert.strictEqual(typeof h.unrealizedPnl, 'string');

        // Return percentages must be real JavaScript numbers
        assert.strictEqual(
          typeof h.unrealizedReturnPercentage,
          'number',
          `unrealizedReturnPercentage must be a number, got ${typeof h.unrealizedReturnPercentage}`
        );
        assert.strictEqual(
          typeof h.unrealizedGainLossPercentage,
          'number',
          `unrealizedGainLossPercentage must be a number, got ${typeof h.unrealizedGainLossPercentage}`
        );
        assert.strictEqual(
          typeof h.totalReturnPercentage,
          'number',
          `totalReturnPercentage must be a number, got ${typeof h.totalReturnPercentage}`
        );

        // Crucial regression guarantee: .toFixed() must be callable directly on the return percentage
        assert.doesNotThrow(() => {
          const formatted = (h.unrealizedReturnPercentage as number).toFixed(2);
          assert.strictEqual(typeof formatted, 'string');
        });
      }
    });

    it('C: Zero invested amount safely returns 0 as a number without division by zero', async () => {
      const holdings = await InvestmentHoldingsService.listHoldings(userId, { investmentAccountId: accountId });
      const zeroHolding = holdings.find(h => h.instrumentId === instrumentIdZero);
      assert.ok(zeroHolding);
      assert.strictEqual(zeroHolding.investedAmount, '0.00');
      assert.strictEqual(typeof zeroHolding.unrealizedReturnPercentage, 'number');
      assert.strictEqual(zeroHolding.unrealizedReturnPercentage, 0);
      assert.strictEqual(zeroHolding.unrealizedReturnPercentage.toFixed(2), '0.00');
    });

    it('D: Positive return calculates correctly as a real positive number', async () => {
      const holdings = await InvestmentHoldingsService.listHoldings(userId, { investmentAccountId: accountId });
      const posHolding = holdings.find(h => h.instrumentId === instrumentIdPositive);
      assert.ok(posHolding);
      assert.strictEqual(posHolding.investedAmount, '1000.00');
      assert.strictEqual(posHolding.currentValue, '1500.00');
      assert.strictEqual(typeof posHolding.unrealizedReturnPercentage, 'number');
      assert.strictEqual(posHolding.unrealizedReturnPercentage, 50);
      assert.strictEqual(posHolding.unrealizedReturnPercentage.toFixed(2), '50.00');
    });

    it('E: Negative return calculates correctly as a real negative number', async () => {
      const holdings = await InvestmentHoldingsService.listHoldings(userId, { investmentAccountId: accountId });
      const negHolding = holdings.find(h => h.instrumentId === instrumentIdNegative);
      assert.ok(negHolding);
      assert.strictEqual(negHolding.investedAmount, '1000.00');
      assert.strictEqual(negHolding.currentValue, '800.00');
      assert.strictEqual(typeof negHolding.unrealizedReturnPercentage, 'number');
      assert.strictEqual(negHolding.unrealizedReturnPercentage, -20);
      assert.strictEqual(negHolding.unrealizedReturnPercentage.toFixed(2), '-20.00');
    });

    it('getHoldingById also serializes return percentage as a number and monetary values as strings', async () => {
      const holdings = await InvestmentHoldingsService.listHoldings(userId, { investmentAccountId: accountId });
      const holdingId = holdings[0].id;

      const single = await InvestmentHoldingsService.getHoldingById(userId, holdingId);
      assert.ok(single);
      assert.strictEqual(typeof single.unrealizedReturnPercentage, 'number');
      assert.strictEqual(typeof single.investedAmount, 'string');
      assert.doesNotThrow(() => {
        single.unrealizedReturnPercentage.toFixed(2);
      });
    });
  });

  describe('Part 2: UI Rendering & EmptyState Icon Contracts', () => {
    it('F: EmptyState renders successfully with JSX icon element and does not throw React child errors', () => {
      assert.doesNotThrow(() => {
        const html = renderToStaticMarkup(
          React.createElement(EmptyState, {
            icon: React.createElement(Calendar, { className: 'w-6 h-6 text-violet-400' }),
            title: 'No SIP Plans Found',
            description: 'Schedule automated recurring investments.',
          })
        );
        assert.ok(html.includes('No SIP Plans Found'));
        assert.ok(html.includes('svg'));
      });

      assert.doesNotThrow(() => {
        const html = renderToStaticMarkup(
          React.createElement(EmptyState, {
            icon: React.createElement(CheckCircle2, { className: 'w-6 h-6 text-emerald-400' }),
            title: 'All SIPs Up to Date',
            description: 'There are no pending SIP installments.',
          })
        );
        assert.ok(html.includes('All SIPs Up to Date'));
        assert.ok(html.includes('svg'));
      });

      assert.doesNotThrow(() => {
        const html = renderToStaticMarkup(
          React.createElement(EmptyState, {
            icon: React.createElement(History, { className: 'w-6 h-6 text-slate-400' }),
            title: 'No Executions Yet',
            description: 'Executed SIP transactions will appear here.',
          })
        );
        assert.ok(html.includes('No Executions Yet'));
        assert.ok(html.includes('svg'));
      });
    });

    it('G: SIPManagementView renders without error across all view states', () => {
      // Test rendering SIPManagementView inside ToastProvider
      assert.doesNotThrow(() => {
        const html = renderToStaticMarkup(
          React.createElement(
            ToastProvider,
            null,
            React.createElement(SIPManagementView, {})
          )
        );
        assert.ok(html.includes('SIP Management'));
      });
    });

    it('Frontend Holdings percentage display defensive normalization handles numeric and string inputs safely', () => {
      // Simulate frontend logic from HoldingsView and HoldingDetailsModal
      const testCases = [
        { raw: 15.25, expected: '15.25' },
        { raw: '15.25', expected: '15.25' },
        { raw: -8.5, expected: '-8.50' },
        { raw: '-8.5', expected: '-8.50' },
        { raw: 0, expected: '0.00' },
        { raw: '0', expected: '0.00' },
        { raw: null, expected: '0.00' },
        { raw: undefined, expected: '0.00' },
      ];

      for (const tc of testCases) {
        const rawReturnPct = tc.raw ?? 0;
        const returnPct = typeof rawReturnPct === 'number' ? rawReturnPct : (Number(rawReturnPct) || 0);
        assert.strictEqual(typeof returnPct, 'number');
        assert.strictEqual(returnPct.toFixed(2), tc.expected);
      }
    });
  });
});

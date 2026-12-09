import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  api,
  setInMemoryCsrfToken,
  clearInMemoryCsrfToken,
} from '../frontend/src/services/api.ts';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('API Response Envelope Unwrapping Regression', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    clearInMemoryCsrfToken();
    setInMemoryCsrfToken('test-auth-csrf-token', 'authenticated');
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearInMemoryCsrfToken();
  });

  it('returns message and action payload for DELETE /api/categories/:id (unused delete)', async () => {
    globalThis.fetch = (async () =>
      jsonResponse({
        success: true,
        action: 'DELETED',
        message: 'Category deleted successfully.',
      })) as typeof fetch;

    const res = await api.categories.delete('cat-123');
    assert.ok(res, 'Expected non-undefined response object');
    assert.equal(res.success, true);
    assert.equal(res.action, 'DELETED');
    assert.equal(res.message, 'Category deleted successfully.');
  });

  it('returns message and action payload for DELETE /api/categories/:id (in-use archive)', async () => {
    globalThis.fetch = (async () =>
      jsonResponse({
        success: true,
        action: 'ARCHIVED',
        message: 'Category is in use and has been archived to preserve transaction history.',
      })) as typeof fetch;

    const res = await api.categories.delete('cat-456');
    assert.ok(res, 'Expected non-undefined response object');
    assert.equal(res.success, true);
    assert.equal(res.action, 'ARCHIVED');
    assert.match(res.message, /archived/i);
  });

  it('unwraps Category data cleanly for POST /api/categories/:id/reactivate', async () => {
    globalThis.fetch = (async () =>
      jsonResponse({
        success: true,
        message: 'Category reactivated successfully.',
        data: {
          id: 'cat-456',
          name: 'Gym',
          type: 'EXPENSE',
          isActive: true,
          isSystem: false,
        },
      })) as typeof fetch;

    const cat = await api.categories.reactivate('cat-456');
    assert.equal(cat.id, 'cat-456');
    assert.equal(cat.name, 'Gym');
    assert.equal(cat.isActive, true);
  });

  it('returns message envelopes for accounts, transactions, assets, liabilities, and goals delete endpoints', async () => {
    const deleteCalls: Array<() => Promise<{ message: string }>> = [
      () => api.accounts.delete('acc-1'),
      () => api.transactions.delete('tx-1'),
      () => api.assets.delete('asset-1'),
      () => api.liabilities.delete('liab-1'),
      () => api.goals.delete('goal-1'),
    ];

    for (const call of deleteCalls) {
      globalThis.fetch = (async () =>
        jsonResponse({
          success: true,
          message: 'Deleted successfully.',
        })) as typeof fetch;

      const res = await call();
      assert.ok(res, 'Delete endpoint should return envelope instead of undefined');
      assert.equal(res.message, 'Deleted successfully.');
    }
  });

  it('preserves explicit null data payloads (e.g. getLatestPrice returning data: null)', async () => {
    globalThis.fetch = (async () =>
      jsonResponse({
        success: true,
        data: null,
      })) as typeof fetch;

    const price = await api.investments.getLatestPrice('inst-1');
    assert.equal(price, null);
  });
});

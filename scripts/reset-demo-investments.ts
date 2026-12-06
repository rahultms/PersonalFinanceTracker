import { closeDb, getRawPgClient } from '../backend/src/db/index.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { logSafeServerError } from '../backend/src/middleware/error.middleware.ts';
import {
  DemoSeedGuardError,
  INVESTMENT_DEMO_EMAIL,
  assertAllowedDemoEmail,
  assertCliDemoAllowed,
  assertCliResetConfirmed,
  assertDemoOperationAllowed,
  isDirectScriptExecution,
  resolveCliServerUrl,
  validateLocalDemoServerUrl,
} from '../backend/src/utils/demo-seed-guard.ts';

export const DEMO_USER_EMAIL = INVESTMENT_DEMO_EMAIL;

/**
 * Resets and purges only an allowlisted demo user's investment data, ensuring
 * real user data, transactions, accounts, and market prices are untouched.
 */
export async function resetDemoInvestments(demoEmail = DEMO_USER_EMAIL) {
  assertDemoOperationAllowed(process.env);
  const normalizedDemoEmail = assertAllowedDemoEmail(demoEmail);

  console.log(`[RESET DEMO] Purging investment demo data for user: ${normalizedDemoEmail}...`);
  await runMigrations();
  const client = await getRawPgClient();

  // 1. Locate demo user
  const userRes = await client.query(`SELECT id, email FROM users WHERE email = $1`, [
    normalizedDemoEmail,
  ]);
  if (userRes.rows.length === 0) {
    console.log(
      `[RESET DEMO] No demo user found with email ${normalizedDemoEmail}. Nothing to purge.`
    );
    return { purged: false, userId: null };
  }

  const userId = userRes.rows[0].id;

  // 2. Cascade delete only demo-user investment data in safe dependency order
  // A. Investment cash movements
  await client.query(`DELETE FROM investment_cash_movements WHERE user_id = $1`, [userId]);

  // B. Investment transactions
  await client.query(`DELETE FROM investment_transactions WHERE user_id = $1`, [userId]);

  // C. Investment holdings
  await client.query(`DELETE FROM investment_holdings WHERE user_id = $1`, [userId]);

  // D. SIP executions and plans
  await client.query(`DELETE FROM sip_executions WHERE user_id = $1`, [userId]);
  await client.query(`DELETE FROM sip_plans WHERE user_id = $1`, [userId]);

  // E. Market prices created with source='DEMO' for this user's instruments
  await client.query(
    `DELETE FROM market_prices 
     WHERE source = 'DEMO' 
       AND instrument_id IN (SELECT id FROM investment_instruments WHERE user_id = $1)`,
    [userId]
  );

  // F. Investment accounts
  await client.query(`DELETE FROM investment_accounts WHERE user_id = $1`, [userId]);

  // G. Investment instruments belonging to demo user
  await client.query(`DELETE FROM investment_instruments WHERE user_id = $1`, [userId]);

  // H. Restore Demo Bank Account to original clean baseline (₹500,000)
  // Strictly applies ONLY to the demo user's "Demo Bank Account" established by the seed
  const bankAccRes = await client.query(
    `SELECT id FROM accounts WHERE user_id = $1 AND name = 'Demo Bank Account' LIMIT 1`,
    [userId]
  );
  if (bankAccRes.rows.length > 0) {
    await client.query(
      `UPDATE accounts 
       SET opening_balance = '500000.00', 
           current_balance = '500000.00',
           updated_at = NOW()
       WHERE id = $1 AND user_id = $2 AND name = 'Demo Bank Account'`,
      [bankAccRes.rows[0].id, userId]
    );
  } else {
    await client.query(
      `INSERT INTO accounts (id, user_id, name, type, institution, opening_balance, current_balance, currency, is_active)
       VALUES (gen_random_uuid(), $1, 'Demo Bank Account', 'BANK', 'Demo Bank', '500000.00', '500000.00', 'INR', true)`,
      [userId]
    );
  }

  console.log(
    `[RESET DEMO] Successfully purged investment demo data and restored Demo Bank Account balance to ₹500,000 for ${normalizedDemoEmail} (${userId}).`
  );
  return { purged: true, userId, email: normalizedDemoEmail };
}

export interface ResetDemoInvestmentsCliOptions {
  argv?: readonly string[];
  envMap?: NodeJS.ProcessEnv;
  demoEmail?: string;
  serverUrl?: string;
  httpHeaders?: Record<string, string>;
  fetchImpl?: typeof fetch;
  resetFn?: (demoEmail?: string) => Promise<any>;
  closeDatabase?: boolean;
}

/**
 * Production-safe CLI entry point for destructive demo investment reset.
 * - Unconditionally rejects production and missing/unrecognized NODE_ENV.
 * - Requires explicit operator confirmation (--confirm-reset, --confirm, or CONFIRM_DEMO_RESET=true).
 * - If an explicit local serverUrl is provided, calls the HTTP endpoint only and
 *   NEVER falls back to direct database deletion when the HTTP request fails or is rejected.
 */
export async function runResetDemoInvestmentsCli(options: ResetDemoInvestmentsCliOptions = {}) {
  const argv = options.argv ?? process.argv;
  const envMap = options.envMap ?? process.env;

  assertCliDemoAllowed('reset:demo', envMap);
  assertCliResetConfirmed(argv, envMap);

  const targetEmail = assertAllowedDemoEmail(options.demoEmail ?? DEMO_USER_EMAIL);
  const rawServerUrl = options.serverUrl ?? resolveCliServerUrl(argv, envMap);

  if (rawServerUrl) {
    const safeOrigin = validateLocalDemoServerUrl(rawServerUrl);
    const fetchFn = options.fetchImpl ?? fetch;
    let res: Response;
    try {
      res = await fetchFn(`${safeOrigin}/api/seed/reset-demo-investments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(options.httpHeaders ?? {}),
        },
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      throw new DemoSeedGuardError(
        'HTTP_FAILED',
        'HTTP demo investment reset request failed. Aborting without destructive CLI fallback.',
        502
      );
    }

    if (!res.ok) {
      throw new DemoSeedGuardError(
        'HTTP_FAILED',
        `HTTP demo investment reset request was rejected with status ${res.status}. Aborting without destructive CLI fallback.`,
        res.status
      );
    }

    const body = (await res.json()) as any;
    console.log(
      '[RESET DEMO] Successfully reset demo investments via server:',
      body.message || 'OK'
    );
    return { mode: 'http' as const, response: body };
  }

  const shouldCloseDb = options.closeDatabase ?? true;
  const doReset = options.resetFn ?? resetDemoInvestments;
  try {
    const result = await doReset(targetEmail);
    console.log('[RESET DEMO] Finished successfully.');
    return { mode: 'direct' as const, result };
  } finally {
    if (shouldCloseDb) {
      await closeDb().catch(() => {});
    }
  }
}

// Allow direct CLI execution
if (isDirectScriptExecution('scripts/reset-demo-investments.ts')) {
  runResetDemoInvestmentsCli()
    .then(() => {
      process.exit(0);
    })
    .catch((err) => {
      logSafeServerError('CLI:ResetDemoInvestments', err);
      process.exit(1);
    });
}

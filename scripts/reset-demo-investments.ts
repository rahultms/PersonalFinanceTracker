import { getRawPgClient } from '../backend/src/db/index.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';

export const DEMO_USER_EMAIL = 'demo@example.local';

/**
 * Resets and purges only the demo user's investment data, ensuring
 * real user data, transactions, accounts, and market prices are untouched.
 */
export async function resetDemoInvestments(demoEmail = DEMO_USER_EMAIL) {
  console.log(`[RESET DEMO] Purging investment demo data for user: ${demoEmail}...`);
  await runMigrations();
  const client = await getRawPgClient();

  // 1. Locate demo user
  const userRes = await client.query(`SELECT id, email FROM users WHERE email = $1`, [demoEmail]);
  if (userRes.rows.length === 0) {
    console.log(`[RESET DEMO] No demo user found with email ${demoEmail}. Nothing to purge.`);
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

  console.log(`[RESET DEMO] Successfully purged investment demo data and restored Demo Bank Account balance to ₹500,000 for ${demoEmail} (${userId}).`);
  return { purged: true, userId, email: demoEmail };
}

// Allow direct CLI execution
if (process.argv.some((arg) => arg.includes('reset-demo-investments'))) {
  (async () => {
    // If the server is running on port 3000, reset through the server to operate on the active process
    try {
      const healthCheck = await fetch('http://localhost:3000/api/health', { signal: AbortSignal.timeout(1500) });
      if (healthCheck.ok) {
        const res = await fetch('http://localhost:3000/api/seed/reset-demo-investments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        });
        if (res.ok) {
          const body = (await res.json()) as any;
          console.log('[RESET DEMO] Successfully reset demo investments via server:', body.message || 'OK');
          process.exit(0);
        }
      }
    } catch {
      // Server not reachable; proceed with direct database reset
    }

    await resetDemoInvestments();
    console.log('[RESET DEMO] Finished successfully.');
    process.exit(0);
  })().catch((err) => {
    console.error('[RESET DEMO] Failed:', err);
    process.exit(1);
  });
}
